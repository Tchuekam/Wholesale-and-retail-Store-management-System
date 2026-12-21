import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  TrendingUp,
  TrendingDown,
  Wallet,
  AlertTriangle,
  Sparkles,
  Download,
  RefreshCw,
  SlidersHorizontal,
  RotateCcw,
  Users,
  ShoppingCart,
  ArrowRight,
  Activity,
  ShieldCheck,
  Calendar,
  WifiOff,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatMoney, formatNumber, paymentLabel } from '../lib/format';
import { useI18n, useT, type TranslationKey } from '../lib/i18n';
import { ForecastChart, ChartLegend, SERIES } from './ui/Chart';
import { Skeleton, SkeletonStats } from './ui/Skeleton';
import {
  computeOfflineBusinessPredictions,
  downloadCsv,
  type BusinessPredictionsData,
} from '../lib/offlinePredictions';

const HORIZONS = [7, 30, 90] as const;
type Horizon = (typeof HORIZONS)[number];

export function BusinessPredictions() {
  const t = useT();
  const { language } = useI18n();
  const [horizon, setHorizon] = useState<Horizon>(30);
  const [data, setData] = useState<BusinessPredictionsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Interactive "What-If" Scenario Simulator state
  const [marginDeltaPct, setMarginDeltaPct] = useState(0); // -10..+20%
  const [expenseDeltaPct, setExpenseDeltaPct] = useState(0); // -30..+30%
  const [stockoutRecoveryPct, setStockoutRecoveryPct] = useState(50); // 0..100%

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<BusinessPredictionsData>(`/reports/predictions?horizon=${horizon}&lang=${language}`, {
        timeout: 12000,
      });
      setData(res);
    } catch {
      try {
        const offline = await computeOfflineBusinessPredictions(horizon);
        setData(offline);
      } catch (err: any) {
        setError(err?.message || 'Could not compute business predictions');
      }
    } finally {
      setLoading(false);
    }
  }, [horizon, language]);

  useEffect(() => {
    load();
  }, [load]);

  const simulation = useMemo(() => {
    if (!data) return null;
    const baseRev = data.kpis.projected_revenue;
    const recoveredRev = (data.kpis.revenue_at_risk_stockout * stockoutRecoveryPct) / 100;
    const recoveredProfit = (data.kpis.profit_at_risk_stockout * stockoutRecoveryPct) / 100;
    const simRev = Math.round(baseRev + recoveredRev);
    const effectiveMarginPct = Math.max(2, Math.min(95, data.kpis.gross_margin_pct + marginDeltaPct));
    const simGrossProfit = Math.round((baseRev * effectiveMarginPct) / 100 + recoveredProfit);
    const simExpenses = Math.round(data.kpis.projected_expenses * (1 + expenseDeltaPct / 100));
    const simNetProfit = simGrossProfit - simExpenses;
    const netDelta = simNetProfit - data.kpis.projected_net_profit;
    return {
      simRev,
      simGrossProfit,
      simExpenses,
      simNetProfit,
      netDelta,
      effectiveMarginPct,
    };
  }, [data, marginDeltaPct, expenseDeltaPct, stockoutRecoveryPct]);

  function handleExportCsv() {
    if (!data) return;
    downloadCsv(
      `magida-predictions-${data.horizon_days}d-${data.today}.csv`,
      ['Date', 'Projected Revenue', 'Conservative', 'Optimistic', 'Gross Profit', 'Projected Expenses', 'Net Profit', 'Orders'],
      data.forecast_series.map((row) => [
        row.date,
        row.revenue,
        row.revenue_low,
        row.revenue_high,
        row.gross_profit,
        row.expenses,
        row.net_profit,
        row.orders,
      ])
    );
  }

  function resetSimulator() {
    setMarginDeltaPct(0);
    setExpenseDeltaPct(0);
    setStockoutRecoveryPct(50);
  }

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <SkeletonStats />
        <div className="card p-5 space-y-3">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-52 w-full" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="card p-8 text-center">
        <div className="font-semibold mb-1">{t('pred.loadError')}</div>
        <p className="text-sm text-ink/50 mb-4">{error}</p>
        <button onClick={load} className="btn-primary mx-auto">
          {t('common.retry')}
        </button>
      </div>
    );
  }

  const momentumUp = data.kpis.momentum_pct >= 0;
  const confidenceBadge =
    data.confidence.level === 'high'
      ? 'badge-success'
      : data.confidence.level === 'medium'
        ? 'badge-warning'
        : 'badge-neutral';

  const healthTone =
    data.health_score >= 75
      ? 'text-emerald-600 dark:text-emerald-400'
      : data.health_score >= 50
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-rose-600 dark:text-rose-400';

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Horizon Selector & Controls */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          {HORIZONS.map((h) => (
            <button
              key={h}
              onClick={() => setHorizon(h)}
              className={horizon === h ? 'chip-on' : 'chip-off'}
              data-testid={`horizon-${h}d`}
            >
              {t('pred.nextDays', { days: h })}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {data.offline_computed && (
            <span className="badge-warning">
              <WifiOff size={11} /> {t('pred.offlineBadge')}
            </span>
          )}
          <span className={confidenceBadge} title={`${data.confidence.active_sales_days} active sales days`}>
            <ShieldCheck size={11} /> {t('pred.confidence', { score: data.confidence.score })}
          </span>
          <button
            onClick={handleExportCsv}
            className="btn-secondary !py-2 !min-h-[36px] !px-3 text-xs"
            title={t('pred.exportCsv')}
          >
            <Download size={14} />
            <span className="hidden sm:inline">{t('pred.exportCsv')}</span>
          </button>
          <button
            onClick={load}
            disabled={loading}
            className="btn-icon !w-9 !h-9"
            title={t('common.refresh')}
            aria-label={t('common.refresh')}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Optional Grounded AI Executive Outlook */}
      {data.ai_outlook?.outlook && (
        <div className="card p-4 sm:p-5 bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 border-0">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-2xl bg-white/10 dark:bg-stone-900/10 flex items-center justify-center shrink-0 mt-0.5">
              <Sparkles size={16} />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] font-bold uppercase tracking-wider opacity-70">
                  {data.ai_outlook.headline || t('pred.aiOutlookTitle')}
                </span>
                <span className="text-[10px] opacity-55 font-mono">{data.ai_outlook.provider}</span>
              </div>
              <p className="text-xs sm:text-sm leading-relaxed opacity-95">{data.ai_outlook.outlook}</p>
              {data.ai_outlook.priorities?.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {data.ai_outlook.priorities.map((p, i) => (
                    <span
                      key={i}
                      className="text-[11px] px-2.5 py-1 rounded-full bg-white/10 dark:bg-stone-900/10 font-medium"
                    >
                      • {p}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Headline Forecast KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="card p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="w-9 h-9 rounded-2xl bg-stone-100 dark:bg-stone-800 text-stone-900 dark:text-stone-100 flex items-center justify-center">
              <TrendingUp size={16} />
            </div>
            <span className={momentumUp ? 'badge-success' : 'badge-danger'}>
              {momentumUp ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
              {momentumUp ? '+' : ''}
              {data.kpis.momentum_pct}%
            </span>
          </div>
          <div className="text-xs text-stone-500 dark:text-stone-400">{t('pred.projectedRevenue')}</div>
          <div className="stat-value mt-0.5 break-words">{formatMoney(data.kpis.projected_revenue)}</div>
          <div className="text-[11px] text-stone-400 mt-1 tabular-nums">
            {formatMoney(data.kpis.projected_revenue_low)} – {formatMoney(data.kpis.projected_revenue_high)}
          </div>
        </div>

        <div className="card p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="w-9 h-9 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
              <Wallet size={16} />
            </div>
            <span className={data.kpis.projected_net_profit >= 0 ? 'badge-success' : 'badge-danger'}>
              {data.kpis.projected_net_margin_pct}%
            </span>
          </div>
          <div className="text-xs text-stone-500 dark:text-stone-400">{t('pred.projectedNetProfit')}</div>
          <div className="stat-value mt-0.5 break-words">{formatMoney(data.kpis.projected_net_profit)}</div>
          <div className="text-[11px] text-stone-400 mt-1 tabular-nums">
            {t('pred.expensesEst')}: {formatMoney(data.kpis.projected_expenses)}
          </div>
        </div>

        <div className="card p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="w-9 h-9 rounded-2xl bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center">
              <AlertTriangle size={16} />
            </div>
            <span className="badge-warning">{data.stockout_risks.length} SKU</span>
          </div>
          <div className="text-xs text-stone-500 dark:text-stone-400">{t('pred.stockoutRisk')}</div>
          <div className="stat-value mt-0.5 break-words">{formatMoney(data.kpis.revenue_at_risk_stockout)}</div>
          <div className="text-[11px] text-stone-400 mt-1 tabular-nums">
            {t('pred.restockBudget')}: {formatMoney(data.kpis.restock_capital_needed)}
          </div>
        </div>

        <div className="card p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="w-9 h-9 rounded-2xl bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 flex items-center justify-center">
              <Activity size={16} />
            </div>
            <span className="badge-info">
              {formatNumber(data.kpis.projected_orders, 0)} {t('pred.orders')}
            </span>
          </div>
          <div className="text-xs text-stone-500 dark:text-stone-400">{t('pred.healthScore')}</div>
          <div className={`stat-value mt-0.5 ${healthTone}`}>{data.health_score}/100</div>
          <div className="text-[11px] text-stone-400 mt-1 tabular-nums">
            {t('pred.dailyAvg')}: {formatMoney(data.kpis.projected_daily_revenue)}
          </div>
        </div>
      </div>

      {/* Revenue Trajectory & Confidence Band Chart */}
      <div className="card p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 className="font-display font-bold text-sm sm:text-base">{t('pred.chartTitle', { days: horizon })}</h2>
            <p className="text-xs text-stone-400 mt-0.5">
              {t('pred.peakDayHint', {
                peak: data.seasonality.peak_day_name,
                slow: data.seasonality.slow_day_name,
              })}
            </p>
          </div>
          <ChartLegend
            items={[
              { color: SERIES.profit, label: t('pred.legendActual') },
              { color: SERIES.forecast, label: t('pred.legendForecast') },
            ]}
          />
        </div>

        <ForecastChart history={data.history_series} forecast={data.forecast_series} />

        {/* Secondary Financial Breakdown Strip */}
        <div className="inset-well grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div>
            <div className="text-stone-400">{t('pred.breakEvenDaily')}</div>
            <div className="font-bold text-sm tabular-nums mt-0.5">
              {data.kpis.break_even_daily_revenue > 0 ? formatMoney(data.kpis.break_even_daily_revenue) : '—'}
            </div>
          </div>
          <div>
            <div className="text-stone-400">{t('pred.pendingOrders')}</div>
            <div className="font-bold text-sm tabular-nums mt-0.5">{formatMoney(data.kpis.pending_po_commitment)}</div>
          </div>
          <div>
            <div className="text-stone-400">{t('pred.netCashflow')}</div>
            <div className="font-bold text-sm tabular-nums mt-0.5">{formatMoney(data.kpis.projected_net_cashflow)}</div>
          </div>
          <div>
            <div className="text-stone-400">{t('pred.deadStockValue')}</div>
            <div className="font-bold text-sm tabular-nums mt-0.5">{formatMoney(data.kpis.dead_stock_value)}</div>
          </div>
        </div>
      </div>

      {/* Ranked Strategic Signals */}
      {data.signals.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {data.signals.map((sig) => {
            const formattedVars: Record<string, string | number> = { ...sig.vars };
            for (const key of ['revenue', 'capital', 'loss', 'breakeven', 'value']) {
              if (typeof formattedVars[key] === 'number') {
                formattedVars[key] = formatMoney(formattedVars[key] as number);
              }
            }
            const tone =
              sig.severity === 'critical'
                ? 'border-l-rose-500'
                : sig.severity === 'warning'
                  ? 'border-l-amber-500'
                  : sig.severity === 'positive'
                    ? 'border-l-emerald-500'
                    : 'border-l-sky-500';
            const badgeCls =
              sig.severity === 'critical'
                ? 'badge-danger'
                : sig.severity === 'warning'
                  ? 'badge-warning'
                  : sig.severity === 'positive'
                    ? 'badge-success'
                    : 'badge-info';

            return (
              <Link
                key={sig.id}
                to={sig.route}
                className={`card card-hover p-4 border-l-4 ${tone} flex items-start justify-between gap-3`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className={badgeCls}>{sig.severity}</span>
                    <span className="font-display font-bold text-sm truncate">
                      {t(sig.title_key as TranslationKey, formattedVars)}
                    </span>
                  </div>
                  <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
                    {t(sig.body_key as TranslationKey, formattedVars)}
                  </p>
                </div>
                <ArrowRight size={15} className="text-stone-400 shrink-0 mt-1" />
              </Link>
            );
          })}
        </div>
      )}

      {/* Interactive "What-If" Business Scenario Simulator */}
      {simulation && (
        <div className="card p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center">
                <SlidersHorizontal size={16} />
              </div>
              <div>
                <h2 className="font-display font-bold text-sm sm:text-base">{t('pred.simulatorTitle')}</h2>
                <p className="text-xs text-stone-400">{t('pred.simulatorSubtitle')}</p>
              </div>
            </div>
            {(marginDeltaPct !== 0 || expenseDeltaPct !== 0 || stockoutRecoveryPct !== 50) && (
              <button onClick={resetSimulator} className="btn-ghost !py-1.5 !min-h-[34px] text-xs">
                <RotateCcw size={13} /> {t('common.clearFilters')}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="inset-well space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">{t('pred.simMargin')}</span>
                <span className="font-mono font-bold tabular-nums">
                  {marginDeltaPct >= 0 ? `+${marginDeltaPct}%` : `${marginDeltaPct}%`} ({simulation.effectiveMarginPct.toFixed(0)}%)
                </span>
              </div>
              <input
                type="range"
                min={-10}
                max={20}
                step={1}
                value={marginDeltaPct}
                onChange={(e) => setMarginDeltaPct(Number(e.target.value))}
                className="w-full accent-stone-900 dark:accent-stone-100"
              />
            </div>

            <div className="inset-well space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">{t('pred.simExpenses')}</span>
                <span className="font-mono font-bold tabular-nums">
                  {expenseDeltaPct >= 0 ? `+${expenseDeltaPct}%` : `${expenseDeltaPct}%`}
                </span>
              </div>
              <input
                type="range"
                min={-30}
                max={30}
                step={5}
                value={expenseDeltaPct}
                onChange={(e) => setExpenseDeltaPct(Number(e.target.value))}
                className="w-full accent-stone-900 dark:accent-stone-100"
              />
            </div>

            <div className="inset-well space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">{t('pred.simRestock')}</span>
                <span className="font-mono font-bold tabular-nums">{stockoutRecoveryPct}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={10}
                value={stockoutRecoveryPct}
                onChange={(e) => setStockoutRecoveryPct(Number(e.target.value))}
                className="w-full accent-stone-900 dark:accent-stone-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 pt-1">
            <div className="p-3 rounded-2xl bg-stone-50 dark:bg-stone-950/60 border border-stone-200/60 dark:border-stone-800">
              <div className="text-[11px] text-stone-400">{t('pred.simRevenueOut')}</div>
              <div className="font-display font-bold text-base sm:text-lg tabular-nums mt-0.5">
                {formatMoney(simulation.simRev)}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-stone-50 dark:bg-stone-950/60 border border-stone-200/60 dark:border-stone-800">
              <div className="text-[11px] text-stone-400">{t('pred.simNetOut')}</div>
              <div className="font-display font-bold text-base sm:text-lg tabular-nums mt-0.5">
                {formatMoney(simulation.simNetProfit)}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-stone-50 dark:bg-stone-950/60 border border-stone-200/60 dark:border-stone-800">
              <div className="text-[11px] text-stone-400">{t('pred.simImpact')}</div>
              <div
                className={`font-display font-bold text-base sm:text-lg tabular-nums mt-0.5 ${
                  simulation.netDelta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {simulation.netDelta >= 0 ? '+' : ''}
                {formatMoney(simulation.netDelta)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bottom 2-Column Deep Forecasts: Stockout Exposure + Category/Customer/Payment */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Stockout Revenue Exposure */}
        <div className="card p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display font-bold text-sm sm:text-base">{t('pred.stockoutTableTitle')}</h3>
              <p className="text-xs text-stone-400">{t('pred.stockoutTableSub', { days: horizon })}</p>
            </div>
            <Link to="/admin/purchasing" className="btn-secondary !py-1.5 !min-h-[34px] !px-3 text-xs">
              <ShoppingCart size={13} /> {t('nav.purchasing')}
            </Link>
          </div>

          {data.stockout_risks.length === 0 ? (
            <div className="inset-well text-center py-8 text-xs text-stone-400">{t('pred.noStockoutRisk')}</div>
          ) : (
            <div className="divide-y divide-stone-200/60 dark:divide-stone-800">
              {data.stockout_risks.slice(0, 8).map((item) => (
                <div key={item.product_id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-xs sm:text-sm truncate">{item.name}</span>
                      <span
                        className={
                          item.status === 'out_of_stock' || item.status === 'critical'
                            ? 'badge-danger'
                            : 'badge-warning'
                        }
                      >
                        {item.days_to_stockout != null && item.days_to_stockout <= 0
                          ? t('pred.outNow')
                          : t('pred.daysLeft', { days: Math.ceil(item.days_to_stockout ?? 0) })}
                      </span>
                    </div>
                    <div className="text-[11px] text-stone-400 mt-0.5 tabular-nums">
                      {t('pred.orderQty', { qty: item.suggested_quantity, unit: item.unit || 'pcs' })} ·{' '}
                      {formatMoney(item.estimated_cost)}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                      -{formatMoney(item.at_risk_revenue)}
                    </div>
                    <div className="text-[10px] text-stone-400">{t('pred.atRiskLabel')}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Category Growth + Customer + Payment Liquidity */}
        <div className="space-y-4">
          <div className="card p-4 sm:p-5 space-y-3">
            <h3 className="font-display font-bold text-sm sm:text-base">{t('pred.categoryForecastTitle')}</h3>
            {data.category_forecasts.length === 0 ? (
              <div className="inset-well text-center py-6 text-xs text-stone-400">{t('pred.notEnoughData')}</div>
            ) : (
              <div className="divide-y divide-stone-200/60 dark:divide-stone-800">
                {data.category_forecasts.slice(0, 6).map((cat) => (
                  <div key={cat.category_name} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold text-xs sm:text-sm truncate">{cat.category_name}</div>
                      <div className="text-[11px] text-stone-400">
                        14d: {formatMoney(cat.recent_14d_revenue)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={
                          cat.trend === 'growing'
                            ? 'badge-success'
                            : cat.trend === 'declining'
                              ? 'badge-danger'
                              : 'badge-neutral'
                        }
                      >
                        {cat.growth_pct >= 0 ? '+' : ''}
                        {cat.growth_pct}%
                      </span>
                      <span className="font-bold text-xs sm:text-sm tabular-nums">
                        {formatMoney(cat.projected_revenue)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-sm sm:text-base flex items-center gap-2">
                <Users size={15} className="text-stone-400" />
                {t('pred.customerPaymentTitle')}
              </h3>
              <Link to="/admin/customers" className="text-xs font-semibold text-stone-600 dark:text-stone-300 hover:underline">
                {t('common.viewAll')}
              </Link>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="inset-well !p-2.5">
                <div className="text-[10px] text-stone-400">{t('pred.repeatRate')}</div>
                <div className="font-display font-bold text-base tabular-nums">{data.customer_outlook.repeat_rate_pct}%</div>
              </div>
              <div className="inset-well !p-2.5">
                <div className="text-[10px] text-stone-400">{t('pred.atRiskClients')}</div>
                <div className="font-display font-bold text-base tabular-nums text-amber-600">
                  {data.customer_outlook.at_risk_count}
                </div>
              </div>
              <div className="inset-well !p-2.5">
                <div className="text-[10px] text-stone-400">{t('pred.recoverable')}</div>
                <div className="font-display font-bold text-sm tabular-nums text-emerald-600">
                  {formatMoney(data.customer_outlook.recoverable_revenue)}
                </div>
              </div>
            </div>

            {data.payment_forecast.length > 0 && (
              <div className="pt-2 border-t border-stone-200/60 dark:border-stone-800 space-y-1.5">
                <div className="text-[11px] font-semibold text-stone-400 flex items-center gap-1.5">
                  <Calendar size={12} /> {t('pred.projectedLiquidity', { days: horizon })}
                </div>
                <div className="flex flex-wrap gap-2">
                  {data.payment_forecast.map((pf) => (
                    <div
                      key={pf.payment_method}
                      className="px-3 py-1.5 rounded-xl bg-stone-100/80 dark:bg-stone-800/70 text-xs flex items-center gap-2"
                    >
                      <span className="font-semibold">{paymentLabel(pf.payment_method, t)}</span>
                      <span className="text-stone-400">{pf.share_pct}%</span>
                      <span className="font-bold tabular-nums">{formatMoney(pf.projected_revenue)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
