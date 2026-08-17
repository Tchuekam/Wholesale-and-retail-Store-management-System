import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Sparkles, AlertTriangle, PackageX, TrendingUp, TrendingDown, ShieldAlert,
  CheckCircle2, ChevronRight, Users,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatMoney, formatNumber, getLocale } from '../lib/format';
import { useT, type TranslationKey } from '../lib/i18n';

/**
 * MAGIDA BRAIN — the proactive briefing at the top of the dashboard.
 *
 * The server (`/reports/insights`) sends language-agnostic insights: a
 * translation `code`, raw `vars`, a `severity` and a one-tap `action`. This
 * component renders them in the device's language, formatting money and weekday
 * names locally. If the server is unreachable it renders nothing — the owner is
 * offline and the rest of the dashboard already tells that story.
 */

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

// Severity → colour. Mirrors the tones the dashboard already uses.
const TONE: Record<Insight['severity'], string> = {
  critical: 'bg-danger-soft text-danger',
  warning: 'bg-amber-400/15 text-amber-600',
  good: 'bg-royal-100 text-royal-600',
  info: 'bg-ink/[0.06] text-ink/60',
};

const ACTION_LABEL: Record<string, TranslationKey> = {
  reorder: 'insights.actionReorder',
  review_stock: 'insights.actionReviewStock',
  view_reports: 'insights.actionViewReports',
  review_sales: 'insights.actionReviewSales',
  review_customers: 'insights.actionReviewCustomers',
};

/** Localised weekday name from a 0=Sunday..6=Saturday index. */
function weekdayName(dow: number): string {
  // 2023-01-01 was a Sunday; add the index to land on the right day.
  const d = new Date(Date.UTC(2023, 0, 1 + dow));
  return new Intl.DateTimeFormat(getLocale(), { weekday: 'long' }).format(d);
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
        .then((d) => alive && (setInsights(d.insights), setFailed(false)))
        .catch(() => alive && setFailed(true));
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  // Nothing to show yet, or offline: stay out of the way.
  if (failed || !insights || insights.length === 0) return null;

  const allClear = insights.length === 1 && insights[0].type === 'all_clear';

  return (
    <div className="card p-4 sm:p-5">
      <div className="flex items-center gap-2 mb-3">
        <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-royal-500 to-royal-700 text-white
                         flex items-center justify-center shrink-0 shadow-royal-glow">
          <Sparkles size={16} />
        </span>
        <div className="min-w-0">
          <h2 className="font-display font-bold text-sm leading-tight">{t('insights.heading')}</h2>
          <p className="text-[11px] text-ink/40 leading-tight">
            {allClear ? t('insights.allClearSub') : t('insights.subheading', { count: insights.length })}
          </p>
        </div>
      </div>

      <div className="space-y-2">
        {insights.map((insight, idx) => {
          const Icon = ICONS[insight.type] || Sparkles;
          const vars: Record<string, string | number> = { ...insight.vars };
          if (insight.vars.value != null) vars.value = formatMoney(insight.vars.value);
          if (insight.vars.weekday != null) vars.weekday = weekdayName(Number(insight.vars.weekday));
          if (vars.qty != null) vars.qty = formatNumber(vars.qty as number, 0);

          const actionLabel = insight.action ? ACTION_LABEL[insight.action.kind] : null;

          return (
            <div
              key={idx}
              className="flex items-center gap-3 rounded-xl border border-black/5 bg-white/40 px-3 py-2.5"
            >
              <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${TONE[insight.severity]}`}>
                <Icon size={16} />
              </span>
              <p className="min-w-0 flex-1 text-sm leading-snug">{t(insight.code, vars)}</p>
              {insight.action && actionLabel && (
                <Link
                  to={insight.action.to}
                  className="shrink-0 inline-flex items-center gap-0.5 text-xs font-semibold text-royal-600
                             hover:text-royal-700 whitespace-nowrap"
                >
                  {t(actionLabel)}
                  <ChevronRight size={14} />
                </Link>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
