import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  TrendingUp, Receipt, AlertTriangle, RefreshCw, WifiOff, Wallet, Boxes,
  ShoppingBag, ChevronRight,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatMoney, formatNumber, formatTime, paymentLabel, getLocale } from '../../lib/format';
import { Skeleton, SkeletonStats, SkeletonList } from '../../components/ui/Skeleton';
import { MagidaBrain } from '../../components/MagidaBrain';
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
      setData(await api.get<DashboardData>('/reports/dashboard'));
    } catch (err: any) {
      setError(err.message || 'Could not load the dashboard');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(() => {
      load(true);
    }, 8000);
    return () => clearInterval(timer);
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-4 max-w-6xl">
        <Skeleton className="h-7 w-32" />
        <SkeletonStats />
        <div className="card p-4 sm:p-5 space-y-3">
          <Skeleton className="h-3.5 w-40" />
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
          <SkeletonList rows={4} />
          <SkeletonList rows={4} />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="card p-8 text-center max-w-md mx-auto mt-6">
        <WifiOff className="mx-auto text-ink/20 mb-3" size={28} />
        <div className="font-semibold mb-1">{t('dash.needsConnection')}</div>
        <p className="text-sm text-ink/50 mb-5">
          {t('dash.needsConnectionBody', { error })}
        </p>
        <button onClick={() => load()} className="btn-primary mx-auto">
          <RefreshCw size={16} /> {t('common.retry')}
        </button>
      </div>
    );
  }

  if (!data) return null;

  const margin = data.today_revenue > 0 ? (data.today_profit / data.today_revenue) * 100 : 0;

  return (
    <div className="space-y-4 max-w-6xl">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="font-display font-extrabold text-xl sm:text-2xl">{t('common.today')}</h1>
          <p className="text-xs text-ink/40 mt-0.5 capitalize">
            {new Date().toLocaleDateString(getLocale(), { weekday: 'long', day: 'numeric', month: 'long' })}
          </p>
        </div>
        <button onClick={() => load(true)} disabled={refreshing} className="btn-ghost !py-2 !px-3 !min-h-[40px] text-xs">
          <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
          {t('common.refresh')}
        </button>
      </div>

      {/* Magida Brain — proactive briefing, above the raw figures. */}
      <MagidaBrain />

      {/* Headline figures */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <Stat
          icon={TrendingUp}
          tone="market"
          label={t('dash.revenue')}
          value={formatMoney(data.today_revenue)}
          hint={data.today_discount > 0 ? t('dash.afterDiscount', { amount: formatMoney(data.today_discount) }) : undefined}
        />
        <Stat icon={Receipt} tone="amber" label={t('dash.transactions')} value={String(data.today_sales_count)} />
        <Stat
          icon={Wallet}
          tone="market"
          label={t('dash.profit')}
          value={formatMoney(data.today_profit)}
          hint={data.today_revenue > 0 ? t('dash.margin', { percent: margin.toFixed(0) }) : undefined}
        />
        <Stat
          icon={ShoppingBag}
          tone="ink"
          label={t('dash.itemsSold')}
          value={formatNumber(data.today_units_sold, 0)}
        />
      </div>

      {/* Inventory value */}
      <div className="card p-4 sm:p-5">
        <div className="flex items-center gap-2 mb-3">
          <Boxes size={16} className="text-ink/40" />
          <h2 className="font-display font-bold text-sm">{t('dash.inventoryOnHand')}</h2>
          <Link to="/admin/inventory" className="link-action ml-auto">
            {t('common.manage')} <ChevronRight size={14} />
          </Link>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <Figure label={t('dash.costValue')} value={formatMoney(data.inventory_cost_value)} />
          <Figure label={t('dash.retailValue')} value={formatMoney(data.inventory_retail_value)} />
          <Figure label={t('dash.activeProducts')} value={String(data.product_count)} className="col-span-2 sm:col-span-1" />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
        {/* Low stock */}
        <Panel
          title={t('dash.lowStock')}
          icon={<AlertTriangle size={16} className="text-danger" />}
          action={
            data.low_stock.length > 0 ? (
              <Link to="/admin/inventory" className="link-action">
                {t('common.viewAll')}
              </Link>
            ) : null
          }
          empty={data.low_stock.length === 0 ? t('dash.nothingLow') : null}
        >
          {data.low_stock.slice(0, 8).map((p) => (
            <Row
              key={p.id}
              left={p.name}
              right={
                <span className={Number(p.stock_quantity) <= 0 ? 'text-danger font-bold' : 'text-danger font-semibold'}>
                  {Number(p.stock_quantity) <= 0 ? t('pos.outOfStock') : `${formatNumber(p.stock_quantity)} ${p.unit}`}
                </span>
              }
            />
          ))}
        </Panel>

        {/* Best sellers today */}
        <Panel
          title={t('dash.topProducts')}
          empty={data.top_products_today.length === 0 ? t('dash.noSalesToday') : null}
        >
          {data.top_products_today.map((p, i) => (
            <Row
              key={i}
              left={
                <>
                  {p.product_name}
                  <span className="text-ink/40"> ×{formatNumber(p.units_sold)}</span>
                </>
              }
              right={<span className="font-semibold">{formatMoney(p.revenue)}</span>}
            />
          ))}
        </Panel>

        {/* Sellers */}
        <Panel title={t('dash.bySeller')} empty={data.by_seller_today.length === 0 ? t('dash.noSalesToday') : null}>
          {data.by_seller_today.map((s, i) => (
            <Row
              key={i}
              left={
                <>
                  {s.seller_name}
                  <span className="text-ink/40"> · {t('reports.salesCount', { count: s.sales_count })}</span>
                </>
              }
              right={<span className="font-semibold">{formatMoney(s.revenue)}</span>}
            />
          ))}
        </Panel>

        {/* Payment mix */}
        <Panel
          title={t('dash.paymentMethods')}
          empty={data.payment_methods_today.length === 0 ? t('dash.noPayments') : null}
        >
          {data.payment_methods_today.map((p, i) => (
            <Row
              key={i}
              left={
                <>
                  {paymentLabel(p.payment_method, t)}
                  <span className="text-ink/40"> · {p.sales_count}</span>
                </>
              }
              right={<span className="font-semibold">{formatMoney(p.revenue)}</span>}
            />
          ))}
        </Panel>
      </div>

      {/* Recent transactions */}
      <div className="card overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-black/5">
          <h2 className="font-display font-bold text-sm">{t('dash.recentSales')}</h2>
          <Link to="/admin/sales" className="link-action">
            {t('dash.allSales')} <ChevronRight size={14} />
          </Link>
        </div>
        {data.recent_sales.length === 0 ? (
          <p className="text-sm text-ink/40 px-4 py-8 text-center">{t('dash.noSales')}</p>
        ) : (
          <div className="divide-y divide-black/5">
            {data.recent_sales.map((s) => (
              <Link
                key={s.id}
                to={`/admin/sales?open=${s.id}`}
                className="flex items-center gap-3 px-4 py-3 active:bg-black/[0.02]"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold truncate">{s.receipt_number || `Sale #${s.id}`}</div>
                  <div className="text-xs text-ink/40 truncate">
                    {formatTime(s.created_at)} · {s.seller_name} · {t(Number(s.item_count) === 1 ? 'pos.item' : 'pos.items', { count: s.item_count })}
                  </div>
                </div>
                <div className="text-sm font-bold tabular-nums shrink-0">{formatMoney(s.total)}</div>
                <ChevronRight size={16} className="text-ink/20 shrink-0" />
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */

const TONES = {
  market: 'bg-royal-100 text-royal-600',
  amber: 'bg-amber-400/15 text-amber-600',
  ink: 'bg-ink/[0.06] text-ink/60',
} as const;

function Stat({
  icon: Icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: typeof TrendingUp;
  label: string;
  value: string;
  hint?: string;
  tone: keyof typeof TONES;
}) {
  return (
    <div className="card p-3.5 sm:p-5">
      <div className={`w-9 h-9 sm:w-11 sm:h-11 rounded-xl flex items-center justify-center mb-2.5 ${TONES[tone]}`}>
        <Icon size={20} />
      </div>
      <div className="text-xs text-ink/50">{label}</div>
      <div className="stat-value break-words">{value}</div>
      {hint && <div className="text-[11px] text-ink/40 mt-0.5">{hint}</div>}
    </div>
  );
}

function Figure({ label, value, className = '' }: { label: string; value: string; className?: string }) {
  return (
    <div className={className}>
      <div className="text-xs text-ink/50">{label}</div>
      <div className="font-display font-bold text-base sm:text-lg tabular-nums">{value}</div>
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
    <div className="card p-4 sm:p-5">
      <div className="flex items-center gap-2 mb-3">
        {icon}
        <h2 className="font-display font-bold text-sm">{title}</h2>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {empty ? <p className="text-sm text-ink/40 py-1">{empty}</p> : <div className="space-y-2">{children}</div>}
    </div>
  );
}

function Row({ left, right }: { left: React.ReactNode; right: React.ReactNode }) {
  return (
    <div className="flex justify-between items-baseline gap-3 text-sm">
      <span className="min-w-0 truncate">{left}</span>
      <span className="shrink-0 tabular-nums">{right}</span>
    </div>
  );
}
