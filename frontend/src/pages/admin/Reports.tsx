import React, { useCallback, useEffect, useState } from 'react';
import { TrendingUp, Receipt, Wallet, Tag, BarChart3, Sparkles, Calculator, Download, WifiOff } from 'lucide-react';
import { api, shouldFallBackOffline } from '../../lib/api';
import { getOfflineReportSummaryAndBreakdown } from '../../lib/offlineData';
import { formatMoney, formatNumber, formatBucket, paymentLabel, localIsoDate, daysAgoLocalIso } from '../../lib/format';
import { Skeleton, SkeletonStats } from '../../components/ui/Skeleton';
import { RevenueTrend, ChartLegend, RankedBars, TrendTable, SERIES } from '../../components/ui/Chart';
import { BusinessPredictions } from '../../components/BusinessPredictions';
import { ZReportExpenses } from '../../components/ZReportExpenses';
import { downloadCsv } from '../../lib/offlinePredictions';
import { useT } from '../../lib/i18n';
import { useLiveRefresh } from '../../lib/liveSync';

type Group = 'day' | 'week' | 'month';

interface Summary {
  from: string;
  to: string;
  group: Group;
  series: { bucket: string; sales_count: number; revenue: number; discount: number; profit: number }[];
  totals: {
    sales_count: number;
    revenue: number;
    discount: number;
    units_sold: number;
    cost_of_goods: number;
    gross_profit?: number;
    expenses?: number;
    net_profit?: number;
    profit: number;
    average_sale: number;
  };
}

interface Breakdown {
  by_seller: { seller_id: number; seller_name: string; sales_count: string; revenue: string; discount: string }[];
  by_product: { product_name: string; units_sold: string; revenue: string; profit: string }[];
  by_category: { category_name: string; units_sold: string; revenue: string }[];
  by_payment_method: { payment_method: string; sales_count: string; revenue: string }[];
}

export default function Reports() {
  const t = useT();
  const [section, setSection] = useState<'overview' | 'predictions' | 'zreport'>('overview');
  const [preset, setPreset] = useState('30d');
  const [from, setFrom] = useState(() => daysAgoLocalIso(29));
  const [to, setTo] = useState(() => localIsoDate());
  const [group, setGroup] = useState<Group>('day');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null);
  const [tab, setTab] = useState<'product' | 'category' | 'seller' | 'payment'>('product');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);

  const presets = [
    { key: 'today', label: t('sales.today'), days: 0, group: 'day' as Group },
    { key: '7d', label: t('reports.7days'), days: 6, group: 'day' as Group },
    { key: '30d', label: t('reports.30days'), days: 29, group: 'day' as Group },
    { key: '12w', label: t('reports.12weeks'), days: 83, group: 'week' as Group },
    { key: '12m', label: t('reports.12months'), days: 364, group: 'month' as Group },
  ];

  const reportTabs = [
    { key: 'product', label: t('reports.tabProducts') },
    { key: 'category', label: t('reports.tabCategories') },
    { key: 'seller', label: t('reports.tabSellers') },
    { key: 'payment', label: t('reports.tabPayments') },
  ] as const;

  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    if (opts?.quiet !== true) setLoading(true);
    setError(null);
    try {
      const query = `from=${from}&to=${to}`;
      const [s, b] = await Promise.all([
        api.get<Summary>(`/reports/summary?${query}&group=${group}`, { timeout: 5000 }),
        api.get<Breakdown>(`/reports/breakdown?${query}`, { timeout: 5000 }),
      ]);
      setSummary(s);
      setBreakdown(b);
      setOffline(false);
    } catch (err: any) {
      if (shouldFallBackOffline(err)) {
        try {
          const local = await getOfflineReportSummaryAndBreakdown({ from, to, group });
          setSummary(local.summary);
          setBreakdown(local.breakdown);
          setOffline(true);
          return;
        } catch {}
      }
      setError(err?.message || 'Could not load reports');
    } finally {
      setLoading(false);
    }
  }, [from, to, group]);

  useEffect(() => {
    load();
  }, [load]);

  useLiveRefresh(['sales', 'expenses', 'catalog'], () => load({ quiet: true }));

  function applyPreset(key: string) {
    const p = presets.find((x) => x.key === key);
    if (!p) return;
    setPreset(key);
    setFrom(daysAgoLocalIso(p.days));
    setTo(localIsoDate());
    setGroup(p.group);
  }

  const trendPoints = (summary?.series ?? []).map((d) => ({
    bucket: d.bucket,
    label: formatBucket(d.bucket, summary!.group),
    revenue: d.revenue,
    profit: d.profit,
    sales_count: d.sales_count,
  }));

  function handleExportSummaryCsv() {
    if (!summary) return;
    downloadCsv(
      `magida-report-${summary.from}-to-${summary.to}.csv`,
      ['Period', 'Sales Count', 'Revenue', 'Discount', 'Gross Profit'],
      (summary.series || []).map((row) => [row.bucket, row.sales_count, row.revenue, row.discount, row.profit])
    );
  }

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="font-display font-extrabold text-xl sm:text-2xl">{t('reports.title')}</h1>
          <p className="text-xs text-ink/40 mt-0.5">{t('reports.subtitle')}</p>
        </div>
        {section === 'overview' && summary && (
          <button onClick={handleExportSummaryCsv} className="btn-secondary !py-2 !min-h-[36px] !px-3 text-xs">
            <Download size={14} /> {t('reports.exportCsv')}
          </button>
        )}
      </div>

      {/* Top Section Switcher: Overview | Business Predictions | Z-Report & Expenses */}
      <div className="flex gap-1.5 overflow-x-auto scrollbar-none -mx-1 px-1 pb-0.5">
        <button
          type="button"
          onClick={() => setSection('overview')}
          className={section === 'overview' ? 'chip-on' : 'chip-off'}
          data-testid="reports-tab-overview"
        >
          <BarChart3 size={14} /> {t('reports.sectionOverview')}
        </button>
        <button
          type="button"
          onClick={() => setSection('predictions')}
          className={section === 'predictions' ? 'chip-on' : 'chip-off'}
          data-testid="reports-tab-predictions"
        >
          <Sparkles size={14} /> {t('reports.sectionPredictions')}
        </button>
        <button
          type="button"
          onClick={() => setSection('zreport')}
          className={section === 'zreport' ? 'chip-on' : 'chip-off'}
          data-testid="reports-tab-zreport"
        >
          <Calculator size={14} /> {t('reports.sectionZReport')}
        </button>
      </div>

      {section === 'predictions' ? (
        <BusinessPredictions />
      ) : section === 'zreport' ? (
        <ZReportExpenses onExpensesChanged={load} />
      ) : (
        <>
          {offline && (
            <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200/70 flex items-center gap-2 text-xs text-amber-900 font-medium">
              <WifiOff size={14} className="shrink-0 text-amber-600" />
              <span className="flex-1">{t('dash.offlineNotice')}</span>
              <button onClick={() => load()} className="shrink-0 font-bold underline">
                {t('common.retry')}
              </button>
            </div>
          )}
          {/* Period */}
      <div className="space-y-2">
        <div className="flex gap-1.5 overflow-x-auto scrollbar-none -mx-1 px-1 pb-0.5">
          {presets.map((p) => (
            <button
              key={p.key}
              onClick={() => applyPreset(p.key)}
              className={preset === p.key ? 'chip-on' : 'chip-off'}
            >
              {p.label}
            </button>
          ))}
        </div>
        <details className="card overflow-hidden">
          <summary className="px-4 py-3 text-sm font-semibold cursor-pointer select-none list-none flex items-center justify-between">
            Custom dates
            <span className="text-xs font-medium text-ink/40 tabular-nums">
              {from} → {to}
            </span>
          </summary>
          <div className="px-4 pb-4 grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-black/5 pt-3">
            <div>
              <label className="label">From</label>
              <input
                type="date"
                className="input"
                value={from}
                max={to}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setPreset('custom');
                }}
              />
            </div>
            <div>
              <label className="label">To</label>
              <input
                type="date"
                className="input"
                value={to}
                min={from}
                onChange={(e) => {
                  setTo(e.target.value);
                  setPreset('custom');
                }}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="label">Group by</label>
              <div className="grid grid-cols-3 gap-1.5">
                {(['day', 'week', 'month'] as Group[]).map((g) => (
                  <button
                    key={g}
                    onClick={() => setGroup(g)}
                    className={`rounded-lg py-2.5 text-xs font-semibold capitalize transition ${
                      group === g ? 'bg-royal-600 text-white' : 'bg-black/5 text-ink/60'
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </details>
      </div>

      {loading ? (
        <div className="space-y-4">
          <SkeletonStats />
          <div className="card p-4 sm:p-5 space-y-3">
            <Skeleton className="h-3.5 w-36" />
            {Array.from({ length: 7 }, (_, i) => (
              <Skeleton key={i} className="h-7" />
            ))}
          </div>
        </div>
      ) : error ? (
        <div className="card p-8 text-center">
          <div className="font-semibold mb-1">Could not load reports</div>
          <p className="text-sm text-ink/50 mb-4">{error}</p>
          <button onClick={() => load()} className="btn-primary mx-auto">
            Retry
          </button>
        </div>
      ) : !summary || !breakdown ? null : (
        <>
          {/* Headline */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
            <Stat icon={TrendingUp} label="Revenue" value={formatMoney(summary.totals.revenue)} />
            <Stat
              icon={Wallet}
              label="Net profit"
              value={formatMoney(summary.totals.net_profit ?? summary.totals.profit)}
            />
            <Stat icon={Receipt} label="Transactions" value={String(summary.totals.sales_count)} />
            <Stat icon={Tag} label="Average sale" value={formatMoney(summary.totals.average_sale)} />
          </div>

          <div className="card p-4 sm:p-5 grid grid-cols-2 sm:grid-cols-5 gap-3 text-sm">
            <Figure label="Items sold" value={formatNumber(summary.totals.units_sold, 0)} />
            <Figure label="Cost of goods" value={formatMoney(summary.totals.cost_of_goods)} />
            <Figure label="Gross profit" value={formatMoney(summary.totals.gross_profit ?? summary.totals.profit)} />
            <Figure label="Expenses" value={formatMoney(summary.totals.expenses ?? 0)} />
            <Figure
              label="Net margin"
              value={
                summary.totals.revenue > 0
                  ? `${(((summary.totals.net_profit ?? summary.totals.profit) / summary.totals.revenue) * 100).toFixed(0)}%`
                  : '—'
              }
            />
          </div>

          {/* Trend */}
          <div className="card p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
              <h2 className="font-display font-bold text-sm">Revenue by {summary.group}</h2>
              <ChartLegend
                items={[
                  { color: SERIES.profit, label: 'Profit kept' },
                  { color: SERIES.cost, label: 'Cost of goods' },
                ]}
              />
            </div>
            {(summary?.series || []).length === 0 ? (
              <EmptyBlock icon={BarChart3} message="No sales in this period." />
            ) : (
              <>
                <RevenueTrend points={trendPoints} />
                <TrendTable points={trendPoints} />
              </>
            )}
          </div>

          {/* Breakdowns */}
          <div>
            <div className="flex gap-1 border-b border-black/5 overflow-x-auto scrollbar-none -mx-3 px-3 sm:mx-0 sm:px-0">
              {reportTabs.map((item) => (
                <button
                  key={item.key}
                  onClick={() => setTab(item.key)}
                  className={`px-3.5 py-2.5 text-sm font-semibold border-b-2 whitespace-nowrap transition ${
                    tab === item.key ? 'border-royal-600 text-royal-600' : 'border-transparent text-ink/50'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="card mt-3 overflow-hidden">
              {tab === 'product' && (
                <RankedList
                  rows={(breakdown?.by_product || []).map((p) => ({
                    key: p.product_name,
                    title: p.product_name,
                    subtitle: `${formatNumber(p.units_sold)} sold · profit ${formatMoney(p.profit)}`,
                    value: Number(p.revenue),
                  }))}
                  empty="No products sold in this period."
                />
              )}
              {tab === 'category' && (
                <RankedList
                  rows={(breakdown?.by_category || []).map((c) => ({
                    key: c.category_name,
                    title: c.category_name,
                    subtitle: `${formatNumber(c.units_sold)} items sold`,
                    value: Number(c.revenue),
                  }))}
                  empty="No category data for this period."
                />
              )}
              {tab === 'seller' && (
                <RankedList
                  rows={(breakdown?.by_seller || []).map((s) => ({
                    key: String(s.seller_id),
                    title: s.seller_name,
                    subtitle: `${s.sales_count} sales${
                      Number(s.discount) > 0 ? ` · ${formatMoney(s.discount)} discounted` : ''
                    }`,
                    value: Number(s.revenue),
                  }))}
                  empty="No seller activity in this period."
                />
              )}
              {tab === 'payment' && (
                <RankedList
                  rows={(breakdown?.by_payment_method || []).map((p) => ({
                    key: p.payment_method,
                    title: paymentLabel(p.payment_method, t),
                    subtitle: `${p.sales_count} transactions`,
                    value: Number(p.revenue),
                  }))}
                  empty="No payments recorded in this period."
                />
              )}
            </div>
          </div>
        </>
      )}
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function Stat({ icon: Icon, label, value }: { icon: typeof TrendingUp; label: string; value: string }) {
  return (
    <div className="card p-3.5 sm:p-5">
      <div className="w-9 h-9 rounded-xl bg-royal-100 text-royal-600 flex items-center justify-center mb-2.5">
        <Icon size={16} />
      </div>
      <div className="text-xs text-ink/50">{label}</div>
      <div className="stat-value break-words">{value}</div>
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-ink/50">{label}</div>
      <div className="font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function EmptyBlock({ icon: Icon, message }: { icon: typeof BarChart3; message: string }) {
  return (
    <div className="py-10 flex flex-col items-center gap-2 text-center">
      <Icon size={28} className="text-ink/20" />
      <p className="text-sm text-ink/40">{message}</p>
    </div>
  );
}

/** Thin wrapper so the four breakdown tabs share one call shape. */
function RankedList({
  rows,
  empty,
}: {
  rows: { key: string; title: string; subtitle: string; value: number }[];
  empty: string;
}) {
  return <RankedBars rows={rows} emptyMessage={empty} />;
}
