import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Sparkles, Send, Loader2, ChevronRight, TrendingUp, TrendingDown,
  PackageX, AlertTriangle, ShieldAlert, CheckCircle2, Users, MessageSquareText,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatMoney, formatNumber } from '../../lib/format';
import { PageHeader } from '../../components/ui/Surface';
import { useT, type TranslationKey } from '../../lib/i18n';

/**
 * MAGIDA COPILOT — ask the business a question.
 *
 * The server classifies the question and answers it from real sales data,
 * returning a translation key plus variables rather than a finished sentence,
 * so the answer renders in whichever of the five languages the device runs.
 */

interface Insight {
  type: string;
  severity: 'critical' | 'warning' | 'good' | 'info';
  code: TranslationKey;
  vars: Record<string, string | number>;
  action: { kind: string; to: string } | null;
}

interface Row {
  label: string;
  value: number;
  sub?: number | null;
  extra?: number | null;
  meta?: string | null;
  status?: string;
  unit?: string;
  signed?: boolean;
}

interface Stat {
  label: TranslationKey;
  value: number;
  money?: boolean;
  signed?: boolean;
}

interface Answer {
  question: string;
  intent: string;
  confidence: number;
  period: string;
  headline: { code: TranslationKey; vars: Record<string, string | number> };
  rows?: Row[];
  stats?: Stat[];
  insights?: Insight[];
  format?: string;
  actions?: { kind: string; to: string }[];
}

const SUGGESTED: { key: TranslationKey; q: TranslationKey }[] = [
  { key: 'copilot.qBriefing', q: 'copilot.qBriefing' },
  { key: 'copilot.qTopProducts', q: 'copilot.qTopProducts' },
  { key: 'copilot.qReorder', q: 'copilot.qReorder' },
  { key: 'copilot.qMargin', q: 'copilot.qMargin' },
  { key: 'copilot.qSlowMoving', q: 'copilot.qSlowMoving' },
  { key: 'copilot.qInactive', q: 'copilot.qInactive' },
  { key: 'copilot.qSalesDrop', q: 'copilot.qSalesDrop' },
];

const INSIGHT_ICONS: Record<string, React.ComponentType<any>> = {
  stockout_risk: AlertTriangle,
  dead_stock: PackageX,
  sales_up: TrendingUp,
  sales_down: TrendingDown,
  below_floor: ShieldAlert,
  inactive_customers: Users,
  margin_drop: TrendingDown,
  all_clear: CheckCircle2,
};

const SEVERITY_TONE: Record<string, string> = {
  critical: 'bg-danger-soft text-danger',
  warning: 'bg-amber-400/15 text-amber-600',
  good: 'bg-royal-100 text-royal-600',
  info: 'bg-ink/[0.06] text-ink/60',
};

const ACTION_LABEL: Record<string, TranslationKey> = {
  reorder: 'insights.actionReorder',
  create_po: 'copilot.actionCreatePO',
  review_stock: 'insights.actionReviewStock',
  view_reports: 'insights.actionViewReports',
  review_sales: 'insights.actionReviewSales',
  review_customers: 'insights.actionReviewCustomers',
};

const STATUS_TONE: Record<string, string> = {
  out_of_stock: 'bg-danger-soft text-danger',
  critical: 'bg-danger-soft text-danger',
  reorder: 'bg-amber-400/15 text-amber-600',
  dead: 'bg-ink/[0.06] text-ink/60',
  slow: 'bg-ink/[0.06] text-ink/60',
  vip: 'bg-royal-100 text-royal-600',
  at_risk: 'bg-amber-400/15 text-amber-600',
  lost: 'bg-danger-soft text-danger',
};

export default function Copilot() {
  const t = useT();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const ask = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q || loading) return;
      setLoading(true);
      setError(null);
      try {
        setAnswer(await api.post<Answer>('/copilot/ask', { question: q }));
      } catch (err: any) {
        setError(err?.message || t('copilot.failed'));
      } finally {
        setLoading(false);
      }
    },
    [loading, t]
  );

  // Open with the briefing so the screen is useful before anything is typed.
  useEffect(() => {
    ask(t('copilot.qBriefing'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    ask(question);
  };

  return (
    <div className="space-y-4 max-w-4xl">
      <PageHeader title={t('copilot.title')} subtitle={t('copilot.subtitle')} />

      {/* Ask box */}
      <form onSubmit={submit} className="card p-3 sm:p-4">
        <div className="flex items-center gap-2">
          <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-royal-500 to-royal-700 text-white
                           flex items-center justify-center shrink-0 shadow-royal-glow">
            <Sparkles size={18} />
          </span>
          <input
            ref={inputRef}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={t('copilot.placeholder')}
            className="input flex-1 !min-h-[44px]"
            maxLength={300}
            aria-label={t('copilot.placeholder')}
          />
          <button type="submit" disabled={loading || !question.trim()} className="btn-primary !px-3 !min-h-[44px]">
            {loading ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
            <span className="hidden sm:inline">{t('copilot.ask')}</span>
          </button>
        </div>

        {/* Starter questions */}
        <div className="flex flex-wrap gap-1.5 mt-3">
          {SUGGESTED.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => {
                setQuestion(t(s.q));
                ask(t(s.q));
              }}
              className="text-xs font-medium px-2.5 py-1.5 rounded-full border border-black/5
                         bg-white/60 text-ink/60 hover:text-royal-600 hover:border-royal-200 transition"
            >
              {t(s.q)}
            </button>
          ))}
        </div>
      </form>

      {error && (
        <div className="card p-4 text-sm text-danger bg-danger-soft border-danger/20">{error}</div>
      )}

      {loading && !answer && (
        <div className="card p-8 flex items-center justify-center gap-2 text-ink/40 text-sm">
          <Loader2 size={16} className="animate-spin" /> {t('copilot.thinking')}
        </div>
      )}

      {answer && (
        <div className="card p-4 sm:p-5 space-y-4">
          {/* Headline — the actual answer, in the device's language */}
          <div className="flex items-start gap-3">
            <span className="w-8 h-8 rounded-lg bg-royal-100 text-royal-600 flex items-center justify-center shrink-0">
              <MessageSquareText size={16} />
            </span>
            <p className="text-[15px] leading-snug font-medium pt-1">
              {t(answer.headline.code, formatVars(answer.headline.vars))}
            </p>
          </div>

          {/* Headline figures */}
          {answer.stats && answer.stats.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {answer.stats.map((s, i) => (
                <div key={i} className="rounded-xl bg-ink/[0.02] border border-black/5 px-3 py-2.5">
                  <div className="text-[11px] text-ink/50">{t(s.label)}</div>
                  <div className={`font-display font-bold text-base tabular-nums ${
                    s.signed ? (s.value < 0 ? 'text-danger' : 'text-royal-600') : ''
                  }`}>
                    {s.signed && s.value > 0 ? '+' : ''}
                    {s.money ? formatMoney(s.value) : formatNumber(s.value, 0)}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Briefing insights */}
          {answer.insights && (
            <div className="space-y-2">
              {answer.insights.map((insight, i) => {
                const Icon = INSIGHT_ICONS[insight.type] || Sparkles;
                const label = insight.action ? ACTION_LABEL[insight.action.kind] : null;
                return (
                  <div key={i} className="flex items-center gap-3 rounded-xl border border-black/5 bg-white/40 px-3 py-2.5">
                    <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${SEVERITY_TONE[insight.severity]}`}>
                      <Icon size={16} />
                    </span>
                    <p className="min-w-0 flex-1 text-sm leading-snug">{t(insight.code, formatVars(insight.vars))}</p>
                    {insight.action && label && (
                      <Link to={insight.action.to} className="shrink-0 link-action whitespace-nowrap">
                        {t(label)} <ChevronRight size={14} />
                      </Link>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Tabular results */}
          {answer.rows && answer.rows.length > 0 && (
            <div className="rounded-xl border border-black/5 overflow-hidden divide-y divide-black/5">
              {answer.rows.map((row, i) => (
                <div key={i} className="flex items-center gap-3 px-3 py-2.5 bg-white/40">
                  <span className="w-6 text-xs font-mono text-ink/30 shrink-0">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium truncate">{row.label}</div>
                    <div className="text-[11px] text-ink/40 truncate">{rowCaption(row, answer.format, t)}</div>
                  </div>
                  {row.status && (
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                      STATUS_TONE[row.status] || 'bg-ink/[0.06] text-ink/60'
                    }`}>
                      {t(`copilot.status_${row.status}` as TranslationKey)}
                    </span>
                  )}
                  <div className={`text-sm font-bold tabular-nums shrink-0 ${
                    row.signed ? (row.value < 0 ? 'text-danger' : 'text-royal-600') : ''
                  }`}>
                    {rowValue(row, answer.format)}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* One-tap actions */}
          {answer.actions && answer.actions.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {answer.actions.map((a, i) => (
                <Link key={i} to={a.to} className="btn-secondary !min-h-[40px] text-xs">
                  {t(ACTION_LABEL[a.kind] || 'insights.actionViewReports')}
                  <ChevronRight size={14} />
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

/** Money-shaped variables are formatted for the device's locale before display. */
function formatVars(vars: Record<string, string | number>): Record<string, string | number> {
  const out: Record<string, string | number> = { ...vars };
  for (const key of ['revenue', 'value', 'profit', 'average', 'current', 'previous']) {
    if (out[key] != null && typeof out[key] === 'number') out[key] = formatMoney(out[key] as number);
  }
  return out;
}

/** The value column means something different per answer shape. */
function rowValue(row: Row, format?: string): string {
  switch (format) {
    case 'reorder':
      return `${formatNumber(row.value, 0)} ${row.unit || ''}`.trim();
    case 'low_stock':
      return `${formatNumber(row.value, 0)} ${row.unit || ''}`.trim();
    case 'movers':
      return `${row.value > 0 ? '+' : ''}${formatMoney(row.value)}`;
    default:
      return formatMoney(row.value);
  }
}

/** The caption under each row, explaining the number in context. */
function rowCaption(row: Row, format: string | undefined, t: (k: TranslationKey, v?: any) => string): string {
  switch (format) {
    case 'product_revenue':
      return t('copilot.capUnitsProfit', { units: formatNumber(row.sub ?? 0), profit: formatMoney(row.extra ?? 0) });
    case 'product_margin':
      return t('copilot.capMargin', { percent: (row.sub ?? 0).toFixed(1), revenue: formatMoney(row.extra ?? 0) });
    case 'reorder':
      return t('copilot.capReorder', {
        days: row.sub == null ? '—' : formatNumber(row.sub, 1),
        cost: formatMoney(row.extra ?? 0),
        supplier: row.meta || t('common.none'),
      });
    case 'low_stock':
      return t('copilot.capLowStock', {
        days: row.sub == null ? '—' : formatNumber(row.sub, 1),
        qty: formatNumber(row.extra ?? 0, 0),
      });
    case 'slow_moving':
      return t('copilot.capSlowMoving', {
        days: row.sub == null ? '—' : formatNumber(row.sub, 0),
        stock: formatNumber(row.extra ?? 0, 0),
      });
    case 'customers':
      return t('copilot.capCustomer', {
        days: row.sub == null ? '—' : formatNumber(row.sub, 0),
        visits: formatNumber(row.extra ?? 0, 0),
        phone: row.meta || '',
      });
    case 'sellers':
      return t('copilot.capSeller', {
        count: formatNumber(row.sub ?? 0, 0),
        discount: formatMoney(row.extra ?? 0),
      });
    case 'movers':
      return t('copilot.capMover', { current: formatMoney(row.sub ?? 0) });
    default:
      return '';
  }
}
