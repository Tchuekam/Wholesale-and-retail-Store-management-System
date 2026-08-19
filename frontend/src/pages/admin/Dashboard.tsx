import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  TrendingUp, Receipt, AlertTriangle, RefreshCw, WifiOff, Wallet, Boxes,
  ShoppingBag, ChevronRight, ArrowUpRight, Clock, Sparkles, User, ArrowRight
} from 'lucide-react';
import { api } from '../../lib/api';
import { getOfflineDashboardMetrics } from '../../lib/offlineData';
import { formatMoney, formatNumber, formatTime, paymentLabel, getLocale } from '../../lib/format';
import { Skeleton, SkeletonStats, SkeletonList } from '../../components/ui/Skeleton';
import { MagidaBrain } from '../../components/MagidaBrain';
import { PromoBanner } from '../../components/PromoBanner';
import { useT } from '../../lib/i18n';

interface DashboardData {
  today_revenue: number;
  today_sales_count: number;
  today_discount: number;
  today_profit: number;
  today_units_sold: number;
  inventory_cost_value: number;
  inventory_retail_value: number;
  product_count: number;
  low_stock: { id: number; name: string; stock_quantity: string; low_stock_threshold: string; unit: string }[];
  top_products_today: { product_name: string; units_sold: string; revenue: string }[];
  by_seller_today: { seller_name: string; sales_count: string; revenue: string }[];
  payment_methods_today: { payment_method: string; sales_count: string; revenue: string }[];
  recent_sales: {
    id: number;
    receipt_number: string | null;
    total: string;
    payment_method: string;
    created_at: string;
    seller_name: string;
    item_count: string;
  }[];
}

export default function Dashboard() {
  const t = useT();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    setError(null);
    try {
      const res = await api.get<DashboardData>('/reports/dashboard', { timeout: 4000 });
      setData({
        ...res,
        low_stock: Array.isArray(res?.low_stock) ? res.low_stock : [],
        top_products_today: Array.isArray(res?.top_products_today) ? res.top_products_today : [],
        recent_sales: Array.isArray(res?.recent_sales) ? res.recent_sales : [],
        by_seller_today: Array.isArray(res?.by_seller_today) ? res.by_seller_today : [],
        payment_methods_today: Array.isArray(res?.payment_methods_today) ? res.payment_methods_today : [],
      });
    } catch {
      // Offline fallback: calculate live metrics directly from local Dexie database
      try {
        const off = await getOfflineDashboardMetrics();
        setData({
          today_revenue: off.todaySalesTotal,
          today_sales_count: off.todaySalesCount,
          today_discount: 0,
          today_profit: off.todayProfit,
          today_units_sold: (off.topSellingProducts || []).reduce((acc, p) => acc + (p?.quantity || 0), 0),
          inventory_cost_value: 0,
          inventory_retail_value: 0,
          product_count: off.totalProductsCount,
          low_stock: [],
          top_products_today: (off.topSellingProducts || []).map((p) => ({
            product_name: p.name,
            units_sold: String(p.quantity),
            revenue: String(p.revenue),
          })),
          by_seller_today: [],
          payment_methods_today: Object.entries(off.salesByPayment || {}).map(([method, rev]) => ({
            payment_method: method,
            sales_count: '1',
            revenue: String(rev),
          })),
          recent_sales: (off.recentSales || []).map((s) => ({
            id: s.local_id,
            receipt_number: s.receipt_number || 'Receipt',
            total: String(s.total),
            payment_method: s.payment_method,
            created_at: s.created_at,
            seller_name: s.seller_name || 'Seller',
            item_count: String(s.items?.length || 1),
          })),
        });
      } catch (err: any) {
        setError(err.message || 'Could not load the dashboard');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(() => {
      load(true);
    }, 10000);
    return () => clearInterval(timer);
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-6 max-w-6xl animate-fade-in">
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
      <div className="card p-8 text-center max-w-md mx-auto mt-8 animate-scale-in">
        <div className="w-12 h-12 rounded-2xl bg-stone-100 dark:bg-stone-800 text-stone-500 flex items-center justify-center mx-auto mb-3">
          <WifiOff size={22} />
        </div>
        <div className="font-display font-bold text-base text-ink-900 dark:text-ink-50 mb-1">
          {t('dash.needsConnection')}
        </div>
        <p className="text-xs text-stone-400 mb-5">
          {t('dash.needsConnectionBody', { error })}
        </p>
        <button onClick={() => load()} className="btn-primary mx-auto">
          <RefreshCw size={14} /> {t('common.retry')}
        </button>
      </div>
    );
  }

  if (!data) return null;

  const margin = data.today_revenue > 0 ? (data.today_profit / data.today_revenue) * 100 : 0;

  // Visual simulation of hourly sales bars (tactile micro-visualization inspired by reference)
  const sparkBars = [35, 60, 45, 80, 95, 70, 50, 85, 100, 65, 40, 75];

  return (
    <div className="space-y-6 max-w-6xl">
      {/* 1. Header with Calm Spacing */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="page-title">{t('common.today')}</h1>
          <p className="meta-label capitalize mt-0.5">
            {new Date().toLocaleDateString(getLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            onClick={() => load(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-800 text-stone-700 dark:text-stone-300 text-xs font-semibold hover:bg-stone-50 transition active:scale-95 shadow-xs"
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin text-stone-900 dark:text-stone-100' : ''} />
            <span>{t('common.refresh')}</span>
          </button>
        </div>
      </div>

      {/* 2. Hero Performance Card (Tactile Overview + Mini Sparkline Histogram) */}
      <div className="card p-5 sm:p-7 relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-3 min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-stone-400 uppercase tracking-wider">Performance Overview</span>
              {margin > 0 && (
                <span className="badge badge-success">
                  <ArrowUpRight size={11} /> +{margin.toFixed(0)}% Margin
                </span>
              )}
            </div>
            <div>
              <div className="text-3xl sm:text-4xl font-display font-extrabold text-ink-900 dark:text-ink-50 tabular-nums">
                {formatMoney(data.today_revenue)}
              </div>
              <div className="text-xs text-stone-400 font-medium mt-1">
                {formatMoney(data.today_profit)} estimated net profit · {data.today_sales_count} transactions
              </div>
            </div>
            <div className="pt-1 flex items-center gap-2">
              <Link
                to="/admin/sales"
                className="pill-action text-xs"
              >
                <span>View Full Sales Log</span>
                <ChevronRight size={14} />
              </Link>
            </div>
          </div>

          {/* Minimalist Micro Bar Matrix (Inspired by Reference Visual Aesthetic) */}
          <div className="inset-well p-4 flex flex-col justify-between w-full md:w-64 h-32 shrink-0">
            <div className="flex items-center justify-between text-[11px] font-semibold text-stone-400">
              <span>Hourly Activity</span>
              <span className="text-stone-700 dark:text-stone-200">{formatNumber(data.today_units_sold)} items sold</span>
            </div>
            <div className="flex items-end justify-between gap-1.5 h-16 pt-2">
              {sparkBars.map((height, idx) => (
                <div key={idx} className="flex-1 flex flex-col justify-end items-center h-full group">
                  <div
                    style={{ height: `${height}%` }}
                    className={`w-full rounded-sm transition-all duration-300 ${
                      idx === 8
                        ? 'bg-stone-900 dark:bg-stone-100'
                        : 'bg-stone-300/80 dark:bg-stone-700 group-hover:bg-stone-400'
                    }`}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Promotional Ads & Broadcasts Banner */}
      <PromoBanner />

      {/* 3. Magida Brain — Intelligence & Proactive Briefing */}
      <MagidaBrain />

      {/* 4. Headline Figures Grid (Tactile Squircle Cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <StatCard
          icon={TrendingUp}
          label={t('dash.revenue')}
          value={formatMoney(data.today_revenue)}
          hint={data.today_discount > 0 ? t('dash.afterDiscount', { amount: formatMoney(data.today_discount) }) : undefined}
          badge={margin > 0 ? `${margin.toFixed(0)}% Margin` : undefined}
        />
        <StatCard
          icon={Receipt}
          label={t('dash.transactions')}
          value={String(data.today_sales_count)}
          hint="Completed at till"
        />
        <StatCard
          icon={Wallet}
          label={t('dash.profit')}
          value={formatMoney(data.today_profit)}
          hint={data.today_revenue > 0 ? t('dash.margin', { percent: margin.toFixed(0) }) : undefined}
        />
        <StatCard
          icon={ShoppingBag}
          label={t('dash.itemsSold')}
          value={formatNumber(data.today_units_sold, 0)}
          hint="Units moved today"
        />
      </div>

      {/* 5. Inventory Valuation Overview */}
      <div className="card p-5 sm:p-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Boxes size={18} className="text-stone-400" />
            <h2 className="section-title">{t('dash.inventoryOnHand')}</h2>
          </div>
          <Link
            to="/admin/inventory"
            className="inline-flex items-center gap-1 text-xs font-semibold text-stone-900 dark:text-stone-100 hover:underline"
          >
            {t('common.manage')} <ChevronRight size={14} />
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="inset-well p-4">
            <div className="meta-label mb-1">{t('dash.costValue')}</div>
            <div className="font-display font-extrabold text-lg sm:text-xl text-ink-900 dark:text-ink-50 tabular-nums">
              {formatMoney(data.inventory_cost_value)}
            </div>
          </div>
          <div className="inset-well p-4">
            <div className="meta-label mb-1">{t('dash.retailValue')}</div>
            <div className="font-display font-extrabold text-lg sm:text-xl text-ink-900 dark:text-ink-50 tabular-nums">
              {formatMoney(data.inventory_retail_value)}
            </div>
          </div>
          <div className="inset-well p-4">
            <div className="meta-label mb-1">{t('dash.activeProducts')}</div>
            <div className="font-display font-extrabold text-lg sm:text-xl text-ink-900 dark:text-ink-50 tabular-nums">
              {formatNumber(data.product_count, 0)} items cataloged
            </div>
          </div>
        </div>
      </div>

      {/* 6. Dual-Column Tactical Panels */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        {/* Low Stock Watchlist */}
        <Panel
          title={t('dash.lowStock')}
          icon={<AlertTriangle size={17} className="text-amber-500" />}
          action={
            (data.low_stock || []).length > 0 ? (
              <Link to="/admin/inventory" className="text-xs font-semibold text-stone-500 hover:text-stone-900 dark:hover:text-stone-100">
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
                  <div className="text-[11px] text-stone-400">Threshold: {p.low_stock_threshold} {p.unit}</div>
                </div>
                <span className={isZero ? 'badge badge-danger' : 'badge badge-warning'}>
                  {isZero ? t('pos.outOfStock') : `${formatNumber(qty)} ${p.unit}`}
                </span>
              </div>
            );
          })}
        </Panel>

        {/* Best Sellers Today */}
        <Panel
          title={t('dash.topProducts')}
          icon={<TrendingUp size={17} className="text-stone-400" />}
          empty={(data.top_products_today || []).length === 0 ? t('dash.noSalesToday') : null}
        >
          {(data.top_products_today || []).slice(0, 6).map((p, i) => (
            <div key={i} className="inset-well p-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-5 h-5 rounded-full bg-stone-200 dark:bg-stone-800 text-[10px] font-bold text-stone-600 dark:text-stone-300 flex items-center justify-center shrink-0">
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">{p.product_name}</div>
                  <div className="text-[11px] text-stone-400">×{formatNumber(p.units_sold)} sold</div>
                </div>
              </div>
              <div className="text-xs font-extrabold text-ink-900 dark:text-ink-50 tabular-nums shrink-0">
                {formatMoney(p.revenue)}
              </div>
            </div>
          ))}
        </Panel>
      </div>

      {/* 7. Recent Transactions (Clean Timeline) */}
      <div className="card p-5 sm:p-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Receipt size={18} className="text-stone-400" />
            <h2 className="section-title">{t('dash.recentSales')}</h2>
          </div>
          <Link to="/admin/sales" className="inline-flex items-center gap-1 text-xs font-semibold text-stone-900 dark:text-stone-100 hover:underline">
            {t('dash.allSales')} <ChevronRight size={14} />
          </Link>
        </div>

        {(data.recent_sales || []).length === 0 ? (
          <p className="text-xs text-stone-400 py-6 text-center">{t('dash.noSales')}</p>
        ) : (
          <div className="space-y-2">
            {(data.recent_sales || []).slice(0, 8).map((s) => (
              <Link
                key={s.id}
                to={`/admin/sales?open=${s.id}`}
                className="inset-well p-3.5 flex items-center justify-between gap-3 hover:border-stone-300 dark:hover:border-stone-700 transition"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-stone-200 dark:bg-stone-800 text-stone-700 dark:text-stone-300 flex items-center justify-center font-bold text-xs shrink-0">
                    <User size={14} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">
                      {s.receipt_number || `Sale #${s.id}`}
                    </div>
                    <div className="text-[11px] text-stone-400 flex items-center gap-1.5 mt-0.5 truncate">
                      <Clock size={11} />
                      <span>{formatTime(s.created_at)}</span>
                      <span>·</span>
                      <span>{s.seller_name}</span>
                      <span>·</span>
                      <span>{t(Number(s.item_count) === 1 ? 'pos.item' : 'pos.items', { count: s.item_count })}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <span className="badge badge-neutral capitalize">{s.payment_method}</span>
                  <span className="font-display font-extrabold text-sm text-ink-900 dark:text-ink-50 tabular-nums">
                    {formatMoney(s.total)}
                  </span>
                  <ChevronRight size={14} className="text-stone-400 shrink-0" />
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------
   Sub-Components
   -------------------------------------------------------------------------- */

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  badge,
}: {
  icon: typeof TrendingUp;
  label: string;
  value: string;
  hint?: string;
  badge?: string;
}) {
  return (
    <div className="card p-4 sm:p-5 flex flex-col justify-between">
      <div className="flex items-center justify-between mb-3">
        <div className="w-9 h-9 rounded-2xl bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 flex items-center justify-center shadow-xs">
          <Icon size={17} strokeWidth={2.2} />
        </div>
        {badge && <span className="badge badge-success text-[10px]">{badge}</span>}
      </div>
      <div>
        <div className="meta-label mb-0.5">{label}</div>
        <div className="font-display font-extrabold text-xl sm:text-2xl text-ink-900 dark:text-ink-50 tabular-nums">
          {value}
        </div>
        {hint && <div className="text-[11px] text-stone-400 mt-1 truncate">{hint}</div>}
      </div>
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
    <div className="card p-5 sm:p-6 flex flex-col justify-between">
      <div className="flex items-center justify-between mb-3.5">
        <div className="flex items-center gap-2">
          {icon}
          <h2 className="section-title">{title}</h2>
        </div>
        {action}
      </div>
      {empty ? (
        <p className="text-xs text-stone-400 py-4 text-center">{empty}</p>
      ) : (
        <div className="space-y-2">{children}</div>
      )}
    </div>
  );
}
