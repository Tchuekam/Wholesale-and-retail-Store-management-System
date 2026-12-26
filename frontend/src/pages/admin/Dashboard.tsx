import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  TrendingUp, Receipt, AlertTriangle, RefreshCw, WifiOff, Wallet, Boxes,
  ShoppingBag, ChevronRight, Clock, User, Camera, CreditCard, ScanLine,
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../../lib/api';
import { getOfflineDashboardMetrics, getUnsyncedTodaySales } from '../../lib/offlineData';
import { formatMoney, formatNumber, formatTime, paymentLabel, getLocale, capitalizeFirst } from '../../lib/format';
import { Skeleton, SkeletonStats, SkeletonList } from '../../components/ui/Skeleton';
import { MagidaBrain } from '../../components/MagidaBrain';
import { PromoBanner } from '../../components/PromoBanner';
import { LaunchChecklist } from '../../components/LaunchChecklist';
import { useT } from '../../lib/i18n';
import { useLiveRefresh } from '../../lib/liveSync';

interface HourlyBucket {
  slot: number;
  label: string;
  revenue: number;
  sales_count: number;
}

interface DashboardData {
  today_revenue: number;
  today_sales_count: number;
  today_discount: number;
  today_gross_profit?: number;
  today_net_profit?: number;
  today_profit: number;
  today_expenses?: number;
  today_units_sold: number;
  hourly_sales?: HourlyBucket[];
  inventory_cost_value: number;
  inventory_retail_value: number;
  product_count: number;
  low_stock: { id: number; name: string; stock_quantity: string; low_stock_threshold: string; unit: string }[];
  top_products_today: { product_name: string; units_sold: string; revenue: string }[];
  by_seller_today: { seller_name: string; sales_count: string; revenue: string }[];
  payment_methods_today: { payment_method: string; sales_count: string; revenue: string }[];
  recent_sales: {
    id: number | string;
    local_id?: string;
    receipt_number: string | null;
    total: string;
    payment_method: string;
    created_at: string;
    seller_name: string;
    item_count: string;
    /** Recorded on this device and not on the store computer yet. */
    unsynced?: boolean;
  }[];
  dues_summary?: {
    open_payable: number;
    open_payable_count: number;
    open_receivable: number;
    open_receivable_count: number;
    overdue_count: number;
  };
}

export default function Dashboard() {
  const t = useT();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [unsyncedMergedCount, setUnsyncedMergedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // Set when a background refresh failed while figures were already on screen:
  // the last good figures stay up with a note instead of being replaced by an error page.
  const [staleSince, setStaleSince] = useState<Date | null>(null);
  const hasDataRef = useRef(false);
  const lastLoadedAtRef = useRef<Date | null>(null);
  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);

  const load = useCallback(async (mode: 'initial' | 'manual' | 'background' = 'initial') => {
    if (mode === 'background' && inFlightRef.current) return;
    const seq = ++requestSeqRef.current;
    const isCurrent = () => seq === requestSeqRef.current;
    inFlightRef.current = true;
    if (mode === 'manual') setRefreshing(true);
    const keepOnFailure = mode !== 'initial' && hasDataRef.current;
    const showError = (message: string) => {
      if (!isCurrent()) return;
      if (keepOnFailure) {
        setStaleSince(lastLoadedAtRef.current);
      } else {
        setError(message);
      }
    };
    const accept = (next: DashboardData, offline: boolean, unsynced: number) => {
      if (!isCurrent()) return;
      hasDataRef.current = true;
      lastLoadedAtRef.current = new Date();
      setError(null);
      setStaleSince(null);
      setOfflineMode(offline);
      setUnsyncedMergedCount(unsynced);
      setData(next);
    };
    try {
      const res = await api.get<DashboardData>('/reports/dashboard', { timeout: 6000 });
      const recentList = Array.isArray(res?.recent_sales) ? res.recent_sales : [];
      const knownLocalIds = new Set(recentList.map((s) => s.local_id).filter((id): id is string => Boolean(id)));
      const unsyncedToday = await getUnsyncedTodaySales(knownLocalIds);

      // Merge any unsynced local sales recorded on this device today so totals are
      // immediately accurate before background sync completes.
      let extraRevenue = 0;
      let extraDiscount = 0;
      let extraCost = 0;
      let extraUnits = 0;
      const paymentsMap = new Map<string, { sales_count: number; revenue: number }>();
      for (const p of Array.isArray(res?.payment_methods_today) ? res.payment_methods_today : []) {
        paymentsMap.set(p.payment_method, {
          sales_count: Number(p.sales_count) || 0,
          revenue: Number(p.revenue) || 0,
        });
      }
      const hourlyMap = new Map<number, HourlyBucket>();
      for (const h of Array.isArray(res?.hourly_sales) ? res.hourly_sales : []) {
        hourlyMap.set(h.slot, { ...h });
      }
      if (hourlyMap.size === 0) {
        for (let slot = 0; slot < 12; slot++) {
          hourlyMap.set(slot, { slot, label: `${String(slot * 2).padStart(2, '0')}h`, revenue: 0, sales_count: 0 });
        }
      }

      const mergedRecent = [...recentList];
      for (const sale of unsyncedToday) {
        const saleTotal = Number(sale.total) || 0;
        extraRevenue += saleTotal;
        extraDiscount += Number(sale.discount) || 0;
        const method = sale.payment_method || 'cash';
        const pm = paymentsMap.get(method) || { sales_count: 0, revenue: 0 };
        pm.sales_count += 1;
        pm.revenue += saleTotal;
        paymentsMap.set(method, pm);

        const dt = new Date(sale.created_at);
        if (Number.isFinite(dt.getTime())) {
          const slot = Math.max(0, Math.min(11, Math.floor(dt.getHours() / 2)));
          const bucket = hourlyMap.get(slot);
          if (bucket) {
            bucket.revenue += saleTotal;
            bucket.sales_count += 1;
          }
        }
        for (const item of sale.items || []) {
          const qty = Number(item.quantity) || 0;
          extraUnits += qty;
          extraCost += (Number(item.cost_price) || 0) * qty;
        }
        mergedRecent.unshift({
          id: sale.local_id,
          local_id: sale.local_id,
          receipt_number: sale.receipt_number || null,
          total: String(sale.total),
          payment_method: sale.payment_method,
          created_at: sale.created_at,
          seller_name: sale.seller_name || '',
          item_count: String(sale.items?.length || 1),
          unsynced: true,
        });
      }

      const baseNet = res.today_net_profit ?? res.today_profit;
      const mergedNet = baseNet + (extraRevenue - extraCost);

      accept({
        ...res,
        today_revenue: (Number(res.today_revenue) || 0) + extraRevenue,
        today_sales_count: (Number(res.today_sales_count) || 0) + unsyncedToday.length,
        today_discount: (Number(res.today_discount) || 0) + extraDiscount,
        today_net_profit: mergedNet,
        today_profit: Math.max(0, mergedNet),
        today_units_sold: (Number(res.today_units_sold) || 0) + extraUnits,
        hourly_sales: Array.from(hourlyMap.values()).sort((a, b) => a.slot - b.slot),
        low_stock: Array.isArray(res?.low_stock) ? res.low_stock : [],
        top_products_today: Array.isArray(res?.top_products_today) ? res.top_products_today : [],
        recent_sales: mergedRecent.slice(0, 10),
        by_seller_today: Array.isArray(res?.by_seller_today) ? res.by_seller_today : [],
        payment_methods_today: Array.from(paymentsMap.entries())
          .map(([payment_method, info]) => ({
            payment_method,
            sales_count: String(info.sales_count),
            revenue: String(info.revenue),
          }))
          .sort((a, b) => Number(b.revenue) - Number(a.revenue)),
      }, false, unsyncedToday.length);
    } catch (apiErr: any) {
      // Fall back to this device's own records only when the store computer is
      // unreachable. Auth or server errors must show as errors, not as a day of zero sales.
      if (!shouldFallBackOffline(apiErr)) {
        showError(apiErr?.message || t('dash.loadFailed'));
        return;
      }

      try {
        const off = await getOfflineDashboardMetrics();
        accept({
          today_revenue: off.todaySalesTotal,
          today_sales_count: off.todaySalesCount,
          today_discount: off.todayDiscountTotal,
          today_gross_profit: off.todayGrossProfit,
          today_net_profit: off.todayNetProfit,
          today_profit: off.todayProfit,
          today_expenses: off.todayExpensesTotal,
          today_units_sold: off.todayUnitsSold,
          hourly_sales: off.hourlySales,
          inventory_cost_value: off.inventoryCostValue,
          inventory_retail_value: off.inventoryRetailValue,
          product_count: off.totalProductsCount,
          low_stock: off.lowStockProducts,
          top_products_today: (off.topSellingProducts || []).map((p) => ({
            product_name: p.name,
            units_sold: String(p.quantity),
            revenue: String(p.revenue),
          })),
          by_seller_today: off.bySellerToday,
          payment_methods_today: Object.entries(off.salesByPayment || {})
            .map(([method, info]) => ({
              payment_method: method,
              sales_count: String(info.count),
              revenue: String(info.revenue),
            }))
            .sort((a, b) => Number(b.revenue) - Number(a.revenue)),
          recent_sales: (off.recentSales || []).map((s) => ({
            id: s.local_id,
            local_id: s.local_id,
            receipt_number: s.receipt_number || null,
            total: String(s.total),
            payment_method: s.payment_method,
            created_at: s.created_at,
            seller_name: s.seller_name || '',
            item_count: String(s.items?.length || 1),
            unsynced: s.status !== 'synced',
          })),
        }, true, off.pendingSyncCount);
      } catch (err: any) {
        showError(err?.message || t('dash.loadFailed'));
      }
    } finally {
      if (isCurrent()) {
        inFlightRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [t]);

  useEffect(() => {
    load('initial');
    // Live figures while the screen is in front; nothing while it is hidden.
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') load('background');
    };
    const timer = setInterval(refreshIfVisible, 10000);
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [load]);

  // Any change on another device (a sale on a phone, a price edit on the web).
  useLiveRefresh(['all'], () => load('background'));

  if (loading) {
    return (
      <div className="space-y-6 max-w-6xl animate-fade-in" aria-busy="true">
        <div className="flex items-center justify-between">
          <Skeleton className="h-8 w-48 rounded-2xl" />
          <Skeleton className="h-9 w-28 rounded-full" />
        </div>
        <SkeletonStats />
        <div className="card p-6 space-y-4">
          <Skeleton className="h-4 w-40 rounded-lg" />
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
            <Skeleton className="h-12 rounded-2xl" />
            <Skeleton className="h-12 rounded-2xl" />
            <Skeleton className="h-12 rounded-2xl" />
          </div>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          <SkeletonList rows={4} />
          <SkeletonList rows={4} />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="card p-8 text-center max-w-md mx-auto mt-8 animate-pop-in" role="alert">
        <div className="w-12 h-12 rounded-2xl bg-stone-100 dark:bg-stone-800 text-stone-500 flex items-center justify-center mx-auto mb-3">
          <WifiOff size={22} />
        </div>
        <div className="font-display font-bold text-base text-ink-900 dark:text-ink-50 mb-1">
          {t('dash.needsConnection')}
        </div>
        <p className="text-xs text-stone-500 mb-5">
          {t('dash.needsConnectionBody', { error })}
        </p>
        <button onClick={() => load('manual')} className="btn-primary mx-auto">
          <RefreshCw size={14} /> {t('common.retry')}
        </button>
      </div>
    );
  }

  if (!data) return null;

  const netProfit = Number(data.today_net_profit ?? data.today_profit) || 0;
  const margin = data.today_revenue > 0 ? (netProfit / data.today_revenue) * 100 : 0;
  const averageSale = data.today_sales_count > 0 ? data.today_revenue / data.today_sales_count : 0;
  const overdueDues = data.dues_summary?.overdue_count || 0;

  // Two-hour revenue buckets from the store's (or this device's) real sales.
  const hourlyBuckets: HourlyBucket[] =
    Array.isArray(data.hourly_sales) && data.hourly_sales.length === 12
      ? data.hourly_sales
      : Array.from({ length: 12 }, (_, slot) => ({
          slot,
          label: `${String(slot * 2).padStart(2, '0')}h`,
          revenue: 0,
          sales_count: 0,
        }));
  const maxSlotRev = Math.max(0, ...hourlyBuckets.map((b) => Number(b.revenue) || 0));
  const peakSlotIdx = maxSlotRev > 0 ? hourlyBuckets.findIndex((b) => Number(b.revenue) === maxSlotRev) : -1;
  const peakLabel =
    peakSlotIdx >= 0
      ? `${String(peakSlotIdx * 2).padStart(2, '0')}h–${String((peakSlotIdx * 2 + 2) % 24).padStart(2, '0')}h`
      : null;

  const payments = data.payment_methods_today || [];
  const paymentsTotal = payments.reduce((sum, p) => sum + (Number(p.revenue) || 0), 0);
  const sellers = data.by_seller_today || [];
  const salesCountLabel = (count: number) =>
    count === 1 ? t('dash.saleOne') : t('dash.saleMany', { count: formatNumber(count, 0) });

  return (
    <div className="space-y-6 max-w-6xl">
      {offlineMode && (
        <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/50 flex items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2 min-w-0">
            <WifiOff size={15} className="shrink-0 text-amber-600" />
            <span className="font-medium">{t('dash.offlineNotice')}</span>
          </div>
          <button onClick={() => load('manual')} className="shrink-0 font-bold underline">
            {t('common.retry')}
          </button>
        </div>
      )}
      {!offlineMode && staleSince && (
        <div className="p-3.5 rounded-2xl bg-stone-100 dark:bg-stone-900 border border-stone-200 dark:border-stone-800 flex items-center justify-between gap-3 text-xs text-stone-700 dark:text-stone-300" role="status">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle size={15} className="shrink-0 text-amber-600" />
            <span className="font-medium">{t('dash.staleNotice', { time: formatTime(staleSince.toISOString()) })}</span>
          </div>
          <button onClick={() => load('manual')} className="shrink-0 font-bold underline">
            {t('common.retry')}
          </button>
        </div>
      )}
      {!offlineMode && unsyncedMergedCount > 0 && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200/70 dark:border-sky-800/50 flex items-center gap-2 text-xs text-sky-900 dark:text-sky-200 font-medium">
          <Clock size={14} className="shrink-0 text-sky-600" />
          <span>
            {unsyncedMergedCount === 1
              ? t('dash.unsyncedOne')
              : t('dash.unsyncedMany', { count: unsyncedMergedCount })}
          </span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="page-title">{t('common.today')}</h1>
          <p className="meta-label mt-0.5">
            {capitalizeFirst(
              new Date().toLocaleDateString(getLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
            )}
          </p>
        </div>

        <button
          onClick={() => load('manual')}
          disabled={refreshing}
          className="btn-secondary self-start sm:self-auto"
        >
          <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
          <span>{t('common.refresh')}</span>
        </button>
      </div>

      <LaunchChecklist
        productCount={data.product_count}
        salesCount={data.today_sales_count + (data.recent_sales?.length || 0)}
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <QuickLink to="/admin/vision?mode=digitize" icon={<ScanLine size={18} />} title={t('digitalizer.title')} />
        <QuickLink to="/admin/vision?mode=receipt" icon={<Camera size={18} />} title={t('receiptScan.title')} />
        <QuickLink
          to="/admin/dues"
          icon={<CreditCard size={18} />}
          tone={overdueDues > 0 ? 'danger' : 'neutral'}
          title={
            <span className="flex items-center gap-1.5">
              <span className="truncate">{t('nav.dues')}</span>
              {overdueDues > 0 && (
                <span className="badge-danger !px-1.5 !py-0 !text-[10px]" aria-label={t('dash.overdueCount', { count: overdueDues })}>
                  {overdueDues}
                </span>
              )}
            </span>
          }
          detail={
            <span className="tabular-nums">
              {formatMoney(data.dues_summary?.open_payable || 0)} · {data.dues_summary?.open_payable_count || 0} {t('dues.openAccounts')}
            </span>
          }
        />
      </div>

      <div className="card p-5 sm:p-7">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-1 min-w-0">
            <div className="meta-label">{t('dash.revenue')}</div>
            <div className="text-3xl sm:text-4xl font-display font-extrabold text-ink-900 dark:text-ink-50 tabular-nums">
              {formatMoney(data.today_revenue)}
            </div>
            {data.today_discount > 0 && (
              <div className="text-xs text-stone-500 font-medium">
                {t('dash.afterDiscount', { amount: formatMoney(data.today_discount) })}
              </div>
            )}
          </div>

          <div className="inset-well p-4 flex flex-col justify-between w-full md:w-72 h-32 shrink-0">
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-stone-500">
              <span>{t('dash.salesByHour')}</span>
              {peakLabel && (
                <span className="text-stone-700 dark:text-stone-200 tabular-nums">{t('dash.busiest', { slot: peakLabel })}</span>
              )}
            </div>
            <div className="flex items-end justify-between gap-1.5 h-16 pt-2" role="img" aria-label={t('dash.salesByHour')}>
              {hourlyBuckets.map((bucket, idx) => {
                const pct = maxSlotRev > 0 ? Math.max(bucket.revenue > 0 ? 12 : 4, Math.round((bucket.revenue / maxSlotRev) * 100)) : 6;
                return (
                  <div
                    key={bucket.slot}
                    title={`${bucket.label}: ${formatMoney(bucket.revenue)} · ${salesCountLabel(Number(bucket.sales_count) || 0)}`}
                    className="flex-1 flex flex-col justify-end items-center h-full group"
                  >
                    <div
                      style={{ height: `${pct}%` }}
                      className={`w-full rounded-sm transition-[height] duration-300 ${
                        idx === peakSlotIdx
                          ? 'bg-stone-900 dark:bg-stone-100'
                          : bucket.revenue > 0
                          ? 'bg-stone-400/90 dark:bg-stone-500 group-hover:bg-stone-600'
                          : 'bg-stone-200/70 dark:bg-stone-800'
                      }`}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <PromoBanner />

      <MagidaBrain />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <StatCard icon={Receipt} label={t('dash.transactions')} value={formatNumber(data.today_sales_count, 0)} />
        <StatCard icon={ShoppingBag} label={t('dash.averageSale')} value={formatMoney(averageSale)} />
        <StatCard
          icon={Wallet}
          label={t('dash.profit')}
          value={formatMoney(netProfit)}
          negative={netProfit < 0}
          hint={
            data.today_expenses
              ? t('dash.afterExpenses', { amount: formatMoney(data.today_expenses) })
              : data.today_revenue > 0
              ? t('dash.margin', { percent: margin.toFixed(0) })
              : undefined
          }
        />
        <StatCard icon={TrendingUp} label={t('dash.itemsSold')} value={formatNumber(data.today_units_sold, 0)} />
      </div>

      <div className="card p-5 sm:p-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Boxes size={18} className="text-stone-400" />
            <h2 className="section-title">{t('dash.inventoryOnHand')}</h2>
          </div>
          <Link
            to="/admin/inventory"
            className="tap-target inline-flex items-center gap-1 text-xs font-semibold text-stone-900 dark:text-stone-100 hover:underline"
          >
            {t('common.manage')} <ChevronRight size={14} />
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <ValueTile label={t('dash.costValue')} value={formatMoney(data.inventory_cost_value)} />
          <ValueTile label={t('dash.retailValue')} value={formatMoney(data.inventory_retail_value)} />
          <ValueTile label={t('dash.activeProducts')} value={formatNumber(data.product_count, 0)} />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <Panel
          title={t('dash.lowStock')}
          icon={<AlertTriangle size={17} className="text-amber-500" />}
          action={
            (data.low_stock || []).length > 0 ? (
              <Link to="/admin/inventory" className="tap-target text-xs font-semibold text-stone-500 hover:text-stone-900 dark:hover:text-stone-100">
                {t('common.viewAll')}
              </Link>
            ) : null
          }
          empty={(data.low_stock || []).length === 0 ? t('dash.nothingLow') : null}
        >
          {(data.low_stock || []).slice(0, 6).map((p) => {
            const qty = Number(p.stock_quantity);
            const isZero = qty <= 0;
            return (
              <div key={p.id} className="inset-well p-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">{p.name}</div>
                  <div className="text-[11px] text-stone-500">
                    {t('dash.alertLevel', { amount: `${formatNumber(Number(p.low_stock_threshold) || 0)} ${p.unit}` })}
                  </div>
                </div>
                <span className={isZero ? 'badge badge-danger' : 'badge badge-warning'}>
                  {isZero ? t('pos.outOfStock') : `${formatNumber(qty)} ${p.unit}`}
                </span>
              </div>
            );
          })}
        </Panel>

        <Panel
          title={t('dash.topProducts')}
          icon={<TrendingUp size={17} className="text-stone-400" />}
          empty={(data.top_products_today || []).length === 0 ? t('dash.noSalesToday') : null}
        >
          {(data.top_products_today || []).slice(0, 6).map((p, i) => (
            <div key={`${p.product_name}-${i}`} className="inset-well p-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-5 h-5 rounded-full bg-stone-200 dark:bg-stone-800 text-[10px] font-bold text-stone-600 dark:text-stone-300 flex items-center justify-center shrink-0">
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">{p.product_name}</div>
                  <div className="text-[11px] text-stone-500">{t('dash.soldCount', { count: formatNumber(Number(p.units_sold) || 0) })}</div>
                </div>
              </div>
              <div className="text-xs font-extrabold text-ink-900 dark:text-ink-50 tabular-nums shrink-0">
                {formatMoney(p.revenue)}
              </div>
            </div>
          ))}
        </Panel>

        <Panel
          title={t('dash.paymentMethods')}
          icon={<Wallet size={17} className="text-stone-400" />}
          empty={payments.length === 0 ? t('dash.noPayments') : null}
        >
          {payments.map((p) => {
            const revenue = Number(p.revenue) || 0;
            const share = paymentsTotal > 0 ? Math.round((revenue / paymentsTotal) * 100) : 0;
            return (
              <div key={p.payment_method} className="inset-well p-3">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="font-bold text-ink-900 dark:text-ink-50 truncate">{paymentLabel(p.payment_method, t)}</span>
                  <span className="font-extrabold tabular-nums text-ink-900 dark:text-ink-50 shrink-0">{formatMoney(revenue)}</span>
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <div className="h-1.5 flex-1 rounded-full bg-stone-200 dark:bg-stone-800 overflow-hidden">
                    <div className="h-full rounded-full bg-stone-700 dark:bg-stone-300" style={{ width: `${share}%` }} />
                  </div>
                  <span className="text-[11px] text-stone-500 tabular-nums shrink-0">
                    {salesCountLabel(Number(p.sales_count) || 0)} · {share}%
                  </span>
                </div>
              </div>
            );
          })}
        </Panel>

        <Panel
          title={t('dash.bySeller')}
          icon={<User size={17} className="text-stone-400" />}
          empty={sellers.length === 0 ? t('dash.noSalesToday') : null}
        >
          {sellers.slice(0, 6).map((s, i) => (
            <div key={`${s.seller_name}-${i}`} className="inset-well p-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">{s.seller_name || t('staff.roleSeller')}</div>
                <div className="text-[11px] text-stone-500">{salesCountLabel(Number(s.sales_count) || 0)}</div>
              </div>
              <div className="text-xs font-extrabold text-ink-900 dark:text-ink-50 tabular-nums shrink-0">
                {formatMoney(s.revenue)}
              </div>
            </div>
          ))}
        </Panel>
      </div>

      <div className="card p-5 sm:p-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Receipt size={18} className="text-stone-400" />
            <h2 className="section-title">{t('dash.recentSales')}</h2>
          </div>
          <Link to="/admin/sales" className="tap-target inline-flex items-center gap-1 text-xs font-semibold text-stone-900 dark:text-stone-100 hover:underline">
            {t('dash.allSales')} <ChevronRight size={14} />
          </Link>
        </div>

        {(data.recent_sales || []).length === 0 ? (
          <p className="text-xs text-stone-500 py-6 text-center">{t('dash.noSales')}</p>
        ) : (
          <div className="space-y-2">
            {(data.recent_sales || []).slice(0, 8).map((s) => {
              // Sales still on this device have no server id yet, so there is no
              // detail page to open.
              const serverId = !s.unsynced && /^\d+$/.test(String(s.id)) ? String(s.id) : null;
              const body = (
                <>
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate flex items-center gap-1.5">
                        <span className="truncate">{s.receipt_number || t('dash.saleNumber', { id: serverId ?? '—' })}</span>
                        {s.unsynced && <span className="badge badge-warning !text-[10px] shrink-0">{t('dash.notSynced')}</span>}
                      </div>
                      <div className="text-[11px] text-stone-500 flex items-center gap-1.5 mt-0.5 truncate">
                        <Clock size={11} />
                        <span>{formatTime(s.created_at)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{s.seller_name || t('staff.roleSeller')}</span>
                        <span aria-hidden="true">·</span>
                        <span>{t(Number(s.item_count) === 1 ? 'pos.item' : 'pos.items', { count: s.item_count })}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span className="badge badge-neutral hidden sm:inline-flex">{paymentLabel(s.payment_method || 'cash', t)}</span>
                    <span className="font-display font-extrabold text-sm text-ink-900 dark:text-ink-50 tabular-nums">
                      {formatMoney(s.total)}
                    </span>
                    {serverId && <ChevronRight size={14} className="text-stone-400 shrink-0" />}
                  </div>
                </>
              );
              return serverId ? (
                <Link
                  key={s.id}
                  to={`/admin/sales?open=${serverId}`}
                  className="inset-well p-3.5 flex items-center justify-between gap-3 hover:border-stone-300 dark:hover:border-stone-700 transition"
                >
                  {body}
                </Link>
              ) : (
                <div key={s.id} className="inset-well p-3.5 flex items-center justify-between gap-3">
                  {body}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function QuickLink({
  to,
  icon,
  title,
  detail,
  tone = 'neutral',
}: {
  to: string;
  icon: React.ReactNode;
  title: React.ReactNode;
  detail?: React.ReactNode;
  tone?: 'neutral' | 'danger';
}) {
  return (
    <Link to={to} className="card card-hover p-3.5 flex items-center gap-3 group">
      <div
        className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
          tone === 'danger'
            ? 'bg-danger-soft dark:bg-danger/20 text-danger'
            : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-200'
        }`}
      >
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">{title}</div>
        {detail && <div className="text-[11px] text-stone-500 truncate">{detail}</div>}
      </div>
      <ChevronRight size={15} className="text-stone-300 group-hover:translate-x-0.5 transition shrink-0" />
    </Link>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  negative = false,
}: {
  icon: typeof TrendingUp;
  label: string;
  value: string;
  hint?: string;
  negative?: boolean;
}) {
  return (
    <div className="card p-4 sm:p-5 flex flex-col justify-between">
      <div className="w-9 h-9 mb-3 rounded-2xl bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 flex items-center justify-center">
        <Icon size={17} strokeWidth={2.2} />
      </div>
      <div className="min-w-0">
        <div className="meta-label mb-0.5">{label}</div>
        <div
          className={`font-display font-extrabold text-lg sm:text-2xl tabular-nums break-words ${
            negative ? 'text-danger' : 'text-ink-900 dark:text-ink-50'
          }`}
        >
          {value}
        </div>
        {hint && <div className="text-[11px] text-stone-500 mt-1 truncate">{hint}</div>}
      </div>
    </div>
  );
}

function ValueTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="inset-well p-4">
      <div className="meta-label mb-1">{label}</div>
      <div className="font-display font-extrabold text-lg sm:text-xl text-ink-900 dark:text-ink-50 tabular-nums">{value}</div>
    </div>
  );
}

function Panel({
  title,
  icon,
  action,
  empty,
  children,
}: {
  title: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  empty: string | null;
  children: React.ReactNode;
}) {
  return (
    <section className="card p-5 sm:p-6 flex flex-col">
      <div className="flex items-center justify-between mb-3.5">
        <div className="flex items-center gap-2">
          {icon}
          <h2 className="section-title">{title}</h2>
        </div>
        {action}
      </div>
      {empty ? (
        <p className="text-xs text-stone-500 py-4 text-center">{empty}</p>
      ) : (
        <div className="space-y-2">{children}</div>
      )}
    </section>
  );
}
