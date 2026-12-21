import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Sparkles, Send, Loader2, ChevronRight, TrendingUp, TrendingDown,
  PackageX, AlertTriangle, ShieldAlert, CheckCircle2, Users, MessageSquareText,
  ArrowRight, Lightbulb, Zap
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatMoney, formatNumber } from '../../lib/format';
import { PageHeader } from '../../components/ui/Surface';
import { AgentChatPanel } from '../../components/AgentChatPanel';
import { useT, type TranslationKey } from '../../lib/i18n';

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
  ai_summary?: string | null;
  ai_action_tip?: string | null;
  ai_provider?: string | null;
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

const ACTION_LABEL: Record<string, TranslationKey> = {
  reorder: 'insights.actionReorder',
  create_po: 'copilot.actionCreatePO',
  review_stock: 'insights.actionReviewStock',
  view_reports: 'insights.actionViewReports',
  review_sales: 'insights.actionReviewSales',
  review_customers: 'insights.actionReviewCustomers',
};

const STATUS_BADGE: Record<string, string> = {
  out_of_stock: 'badge-danger',
  critical: 'badge-danger',
  reorder: 'badge-warning',
  dead: 'badge-neutral',
  slow: 'badge-neutral',
  vip: 'badge-success',
  at_risk: 'badge-warning',
  lost: 'badge-danger',
};

interface SkillItem {
  id: string;
  category: string;
  name: string;
  description: string;
}

const SKILL_PROMPTS: Record<string, TranslationKey> = {
  analytics: 'agent.qOverview',
  forensics: 'agent.qAnomalies',
  merchandising: 'agent.qBasketPairs',
  predictions: 'agent.qForecast',
  multistore: 'agent.qCompareStores',
  catalog: 'agent.qInventoryCsv',
  inventory: 'agent.qReorderPo',
  customers: 'agent.qDues',
  finance: 'agent.qFx',
  multimodal: 'agent.qPhotoTip',
  web_search: 'agent.qDeepResearch',
  documents: 'agent.qExecPack',
  memory: 'agent.qMemories',
};

export default function Copilot() {
  const t = useT();
  const [tab, setTab] = useState<'agent' | 'briefing'>('agent');
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [launchPrompt, setLaunchPrompt] = useState<{ text: string; id: number } | null>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const loadingRef = useRef(false);

  useEffect(() => {
    api
      .get<{ skills: SkillItem[] }>('/agent/skills', { timeout: 6000, noRetry: true })
      .then((res) => {
        if (Array.isArray(res?.skills)) setSkills(res.skills);
      })
      .catch(() => {});
  }, []);

  const ask = useCallback(
    async (text: string) => {
      const q = text?.trim();
      if (!q || loadingRef.current) return;
      loadingRef.current = true;
      setLoading(true);
      setError(null);
      try {
        const res = await api.post<Answer>('/copilot/ask', { question: q });
        setAnswer(res);
      } catch (err: any) {
        setError(err?.message || t('copilot.failed'));
      } finally {
        loadingRef.current = false;
        setLoading(false);
      }
    },
    [t]
  );

  useEffect(() => {
    ask(t('copilot.qBriefing'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim() || t('copilot.qBriefing');
    setQuestion(q);
    ask(q);
  };

  return (
    <div className="space-y-5 max-w-6xl pb-10">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <PageHeader title={t('agent.title')} subtitle={t('agent.subtitle')} />
        <div className="inline-flex items-center p-1 rounded-full bg-stone-100 dark:bg-stone-800 border border-stone-200/70 dark:border-stone-700/70 self-start sm:self-auto shrink-0">
          <button
            type="button"
            onClick={() => setTab('agent')}
            className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition ${
              tab === 'agent'
                ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 shadow-xs'
                : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
            }`}
          >
            {t('agent.tabAgent')}
          </button>
          <button
            type="button"
            onClick={() => setTab('briefing')}
            className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition ${
              tab === 'briefing'
                ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 shadow-xs'
                : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
            }`}
          >
            {t('agent.tabBriefing')}
          </button>
        </div>
      </div>

      {tab === 'agent' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
          <div className="lg:col-span-2 card overflow-hidden h-[68vh] min-h-[480px] flex flex-col">
            <AgentChatPanel externalPrompt={launchPrompt} />
          </div>
          <div className="card p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-ink-900 dark:text-ink-50">
              <Sparkles size={15} className="text-stone-500" />
              <span>{t('agent.skillsTitle')}</span>
            </div>
            <div className="space-y-2 max-h-[58vh] overflow-y-auto pr-1">
              {skills.map((skill) => {
                const promptKey = SKILL_PROMPTS[skill.id] || 'agent.qOverview';
                return (
                  <button
                    key={skill.id}
                    type="button"
                    onClick={() => setLaunchPrompt({ text: t(promptKey), id: Date.now() })}
                    className="w-full text-left inset-well p-3 space-y-1 hover:border-stone-400 dark:hover:border-stone-600 transition cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-ink-900 dark:text-ink-50">{skill.name}</span>
                      <span className="badge badge-neutral text-[9px] py-0">{skill.category}</span>
                    </div>
                    <p className="text-[11px] text-stone-500 leading-relaxed">{skill.description}</p>
                    <div className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300 pt-0.5">
                      <span>{t('agent.skillTry')}</span>
                      <ArrowRight size={10} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-6 max-w-4xl">

      {/* Ask Box (Tactile Input Card) */}
      <form onSubmit={submit} className="card p-4 sm:p-5 space-y-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400">
              <Sparkles size={16} />
            </span>
            <input
              ref={inputRef}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={t('copilot.placeholder')}
              className="pill-search"
              maxLength={300}
              aria-label={t('copilot.placeholder')}
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="pill-action shrink-0"
          >
            {loading ? <Loader2 size={15} className="animate-spin" /> : <Send size={14} />}
            <span className="hidden sm:inline">{t('copilot.ask')}</span>
          </button>
        </div>


        {/* Starter Question Pills */}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {SUGGESTED.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => {
                setQuestion(t(s.q));
                ask(t(s.q));
              }}
              className="chip chip-off !min-h-[32px] !py-1 text-[11px]"
            >
              {t(s.q)}
            </button>
          ))}
        </div>
      </form>

      {error && (
        <div className="card p-4 text-xs font-semibold text-rose-600 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800">
          {error}
        </div>
      )}

      {loading && !answer && (
        <div className="card p-12 flex flex-col items-center justify-center gap-2 text-stone-400 text-xs animate-fade-in">
          <Loader2 size={20} className="animate-spin text-stone-900 dark:text-stone-100" />
          <span>{t('copilot.thinking')}</span>
        </div>
      )}

      {answer && (
        <div className="card p-5 sm:p-7 space-y-6 animate-pop-in">
          {/* Headline Answer Block */}
          <div className="flex items-start justify-between gap-3.5 pb-4 border-b border-stone-200/60 dark:border-stone-800">
            <div className="flex items-start gap-3.5 min-w-0">
              <span className="w-10 h-10 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0 shadow-sm">
                <MessageSquareText size={18} />
              </span>
              <div className="min-w-0 pt-0.5">
                <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                  <span className="text-[11px] font-bold text-stone-400 uppercase tracking-wider">
                    AI Copilot Response
                  </span>
                  {answer.ai_provider && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/60 dark:border-indigo-800/60">
                      <Zap size={10} className="text-amber-500" />
                      {answer.ai_provider}
                    </span>
                  )}
                </div>
                <p className="text-base sm:text-lg font-bold text-ink-900 dark:text-ink-50 leading-snug">
                  {t(answer.headline.code, formatVars(answer.headline.vars))}
                </p>
              </div>
            </div>
          </div>

          {/* AI Grounded Executive Summary & Action Tip */}
          {answer.ai_summary && (
            <div className="rounded-2xl p-4 bg-gradient-to-br from-indigo-50/70 via-purple-50/40 to-stone-50/60 dark:from-indigo-950/30 dark:via-purple-950/20 dark:to-stone-900/40 border border-indigo-100 dark:border-indigo-900/50 space-y-2.5">
              <div className="flex items-center gap-2 text-indigo-900 dark:text-indigo-200 font-semibold text-xs">
                <Sparkles size={14} className="text-indigo-600 dark:text-indigo-400" />
                <span>Executive AI Intelligence</span>
              </div>
              <p className="text-xs sm:text-sm text-stone-700 dark:text-stone-300 leading-relaxed font-medium">
                {answer.ai_summary}
              </p>
              {answer.ai_action_tip && (
                <div className="pt-2 border-t border-indigo-200/40 dark:border-indigo-800/40 flex items-start gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                  <Lightbulb size={14} className="text-amber-500 shrink-0 mt-0.5" />
                  <span>{answer.ai_action_tip}</span>
                </div>
              )}
            </div>
          )}


          {/* Headline Stats Grid */}
          {answer.stats && answer.stats.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {answer.stats.map((s, i) => (
                <div key={i} className="inset-well p-3.5">
                  <div className="meta-label mb-0.5">{t(s.label)}</div>
                  <div className={`font-display font-extrabold text-lg tabular-nums text-ink-900 dark:text-ink-50 ${
                    s.signed ? (s.value < 0 ? 'text-rose-600' : 'text-emerald-600') : ''
                  }`}>
                    {s.signed && s.value > 0 ? '+' : ''}
                    {s.money ? formatMoney(s.value) : formatNumber(s.value, 0)}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Key Insights List */}
          {answer.insights && answer.insights.length > 0 && (
            <div className="space-y-2">
              {answer.insights.map((insight, i) => {
                const Icon = INSIGHT_ICONS[insight.type] || Sparkles;
                const label = insight.action ? ACTION_LABEL[insight.action.kind] : null;
                return (
                  <div key={i} className="inset-well p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-8 h-8 rounded-full bg-white dark:bg-stone-800 text-stone-800 dark:text-stone-200 flex items-center justify-center shrink-0 shadow-xs">
                        <Icon size={15} />
                      </span>
                      <p className="text-xs font-medium text-ink-900 dark:text-ink-50 leading-relaxed min-w-0">
                        {t(insight.code, formatVars(insight.vars))}
                      </p>
                    </div>
                    {insight.action && label && (
                      <Link to={insight.action.to} className="pill-action text-[11px] !py-1.5 !px-3 shrink-0 self-end sm:self-auto">
                        <span>{t(label)}</span>
                        <ChevronRight size={12} />
                      </Link>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Tabular Structured Results */}
          {answer.rows && answer.rows.length > 0 && (
            <div className="inset-well !p-0 overflow-hidden divide-y divide-stone-200/60 dark:divide-stone-800">
              {answer.rows.map((row, i) => (
                <div key={i} className="flex items-center gap-3 p-3.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition">
                  <span className="w-6 text-xs font-mono font-bold text-stone-400 shrink-0">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">{row.label}</div>
                    <div className="text-[11px] text-stone-400 truncate">{rowCaption(row, answer.format, t)}</div>
                  </div>
                  {row.status && (
                    <span className={`badge ${STATUS_BADGE[row.status] || 'badge-neutral'} shrink-0`}>
                      {t(`copilot.status_${row.status}` as TranslationKey)}
                    </span>
                  )}
                  <div className={`text-xs font-extrabold tabular-nums text-ink-900 dark:text-ink-50 shrink-0 ${
                    row.signed ? (row.value < 0 ? 'text-rose-600' : 'text-emerald-600') : ''
                  }`}>
                    {rowValue(row, answer.format)}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Quick Actions */}
          {answer.actions && answer.actions.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-2">
              {answer.actions.map((a, i) => (
                <Link key={i} to={a.to} className="pill-action text-xs">
                  <span>{t(ACTION_LABEL[a.kind] || 'insights.actionViewReports')}</span>
                  <ArrowRight size={13} />
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
        </div>
      )}
    </div>
  );
}

function formatVars(vars: Record<string, string | number>): Record<string, string | number> {
  const out: Record<string, string | number> = { ...vars };
  for (const key of ['revenue', 'value', 'profit', 'average', 'current', 'previous']) {
    if (out[key] != null && typeof out[key] === 'number') out[key] = formatMoney(out[key] as number);
  }
  return out;
}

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
