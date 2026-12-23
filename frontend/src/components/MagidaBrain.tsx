import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Sparkles, AlertTriangle, PackageX, TrendingUp, TrendingDown, ShieldAlert,
  CheckCircle2, ChevronRight, Users, ArrowRight
} from 'lucide-react';
import { api } from '../lib/api';
import { formatMoney, formatNumber, getLocale } from '../lib/format';
import { useT, type TranslationKey } from '../lib/i18n';

interface Insight {
  type: string;
  severity: 'critical' | 'warning' | 'good' | 'info';
  code: TranslationKey;
  vars: Record<string, string | number> & { value?: number; weekday?: number };
  action: { kind: string; to: string } | null;
}

const ICONS: Record<string, typeof AlertTriangle> = {
  stockout_risk: AlertTriangle,
  dead_stock: PackageX,
  sales_up: TrendingUp,
  sales_down: TrendingDown,
  below_floor: ShieldAlert,
  inactive_customers: Users,
  margin_drop: TrendingDown,
  all_clear: CheckCircle2,
};

const TONE: Record<Insight['severity'], string> = {
  critical: 'badge-danger',
  warning: 'badge-warning',
  good: 'badge-success',
  info: 'badge-neutral',
};

const ACTION_LABEL: Record<string, TranslationKey> = {
  reorder: 'insights.actionReorder',
  review_stock: 'insights.actionReviewStock',
  view_reports: 'insights.actionViewReports',
  review_sales: 'insights.actionReviewSales',
  review_customers: 'insights.actionReviewCustomers',
};

const AGENT_PROMPT_BY_TYPE: Record<string, TranslationKey> = {
  stockout_risk: 'agent.qReplenishPlan',
  dead_stock: 'agent.qDailyPrep',
  sales_down: 'agent.qProfitLeaks',
  below_floor: 'agent.qAnomalies',
  inactive_customers: 'agent.qCollectDebt',
  margin_drop: 'agent.qOptimizePrice',
};

function weekdayName(dow: number): string {
  const d = new Date(Date.UTC(2023, 0, 1 + dow));
  return new Intl.DateTimeFormat(getLocale(), { weekday: 'long', timeZone: 'UTC' }).format(d);
}

export function MagidaBrain() {
  const t = useT();
  const [insights, setInsights] = useState<Insight[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .get<{ insights: Insight[] }>('/reports/insights')
        .then((d) => alive && (setInsights(Array.isArray(d?.insights) ? d.insights : []), setFailed(false)))
        .catch(() => alive && setFailed(true));
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  if (failed || !insights || insights.length === 0) return null;

  const allClear = insights.length === 1 && insights[0].type === 'all_clear';

  return (
    <div className="card p-5 sm:p-6 relative overflow-hidden">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2.5">
          <span className="w-9 h-9 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0 shadow-sm">
            <Sparkles size={17} strokeWidth={2.2} />
          </span>
          <div>
            <h2 className="section-title">{t('insights.heading')}</h2>
            <p className="meta-label">
              {allClear ? t('insights.allClearSub') : t('insights.subheading', { count: insights.length })}
            </p>
          </div>
        </div>
        <Link
          to="/admin/copilot"
          className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 text-stone-800 dark:text-stone-200 text-xs font-semibold transition active:scale-95"
        >
          <span>Ask Copilot</span>
          <ArrowRight size={13} />
        </Link>
      </div>

      <div className="space-y-2.5">
        {insights.map((it, idx) => {
          const Icon = ICONS[it.type] || Sparkles;
          const formattedVars: Record<string, any> = { ...it.vars };
          if (typeof formattedVars.value === 'number') {
            formattedVars.value = formatMoney(formattedVars.value);
          }
          if (typeof formattedVars.amount === 'number') {
            formattedVars.amount = formatMoney(formattedVars.amount);
          }
          if (typeof formattedVars.count === 'number') {
            formattedVars.count = formatNumber(formattedVars.count);
          }
          if (typeof formattedVars.weekday === 'number') {
            formattedVars.weekday = weekdayName(formattedVars.weekday);
          }

          const message = t(it.code, formattedVars);
          const actionKey = it.action ? ACTION_LABEL[it.action.kind] : null;

          return (
            <div
              key={idx}
              className="inset-well p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-3 min-w-0">
                <span className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                  it.severity === 'critical'
                    ? 'bg-rose-100 dark:bg-rose-950/80 text-rose-600'
                    : it.severity === 'warning'
                    ? 'bg-amber-100 dark:bg-amber-950/80 text-amber-600'
                    : 'bg-emerald-100 dark:bg-emerald-950/80 text-emerald-600'
                }`}>
                  <Icon size={14} strokeWidth={2.2} />
                </span>
                <p className="text-xs font-medium text-ink-900 dark:text-ink-50 leading-relaxed min-w-0">
                  {message}
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-auto">
                {AGENT_PROMPT_BY_TYPE[it.type] && (
                  <Link
                    to={`/admin/copilot?prompt=${encodeURIComponent(t(AGENT_PROMPT_BY_TYPE[it.type]))}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/70 text-[11px] font-semibold transition"
                  >
                    <Sparkles size={11} />
                    <span>{t('insights.askAgent')}</span>
                  </Link>
                )}
                {it.action && actionKey && (
                  <Link
                    to={it.action.to}
                    className="pill-action text-[11px] !py-1.5 !px-3"
                  >
                    <span>{t(actionKey)}</span>
                    <ChevronRight size={12} />
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
