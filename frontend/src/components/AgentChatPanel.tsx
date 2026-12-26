import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Sparkles,
  ArrowUp,
  Loader2,
  FileText,
  Download,
  Printer,
  Copy,
  ExternalLink,
  ArrowRight,
  CheckCircle2,
  XCircle,
  Zap,
  Mic,
  MicOff,
  Wrench,
  ShieldAlert,
  RefreshCw,
  Paperclip,
  Image as ImageIcon,
  X,
  Brain,
  Trash2,
  KeyRound,
  BarChart3,
  PanelLeft,
  Search,
  Plus,
  Compass,
  Globe,
  ChevronDown,
  Package,
  MessageSquare,
  Volume2,
  VolumeX,
  TrendingDown,
  Users,
  Sliders,
  Layers,
  Cpu,
  Square,
  RotateCcw,
  Check,
  AlertTriangle,
  ShieldCheck,
  Info,
} from 'lucide-react';
import { api, buildIdentityHeaders, recoverFromUnauthorized } from '../lib/api';
import { getApiBase } from '../lib/serverUrl';
import { useAuth } from '../lib/auth';
import { useI18n, type TranslationKey } from '../lib/i18n';
import { useToast } from './ui/Toast';
import { MarkdownText } from './ui/MarkdownText';
import { markdownToPlainText } from '../lib/markdown';
import { toolActivity, toolActivityKey } from '../lib/agentActivity';

export interface AgentArtifact {
  filename: string;
  mime_type: string;
  format: 'html' | 'csv' | 'markdown' | 'txt';
  title: string;
  printable?: boolean;
  content: string;
}

export interface AgentCitation {
  title: string;
  url: string;
  snippet?: string;
}

export interface AgentToolLog {
  tool: string;
  status: string;
  summary?: string;
}

export interface AgentAction {
  kind: 'navigate' | 'link';
  to: string;
  label: string;
}

export interface AgentConfirmation {
  token: string;
  tool: string;
  summary: string;
  preview?: unknown;
  resolved?: 'approved' | 'cancelled';
}

/**
 * The card for a change that needs approval can arrive twice: as soon as the
 * change is prepared, and again with the finished answer. The user may
 * approve or cancel in between, so a later copy of the same card must not
 * bring the buttons back.
 */
export function mergeConfirmation(
  current: AgentConfirmation | null | undefined,
  incoming: AgentConfirmation | null | undefined
): AgentConfirmation | null {
  if (!incoming) return current ?? null;
  if (current?.resolved && current.token === incoming.token) return { ...incoming, resolved: current.resolved };
  return incoming;
}

export interface AgentVisual {
  kind: 'kpi_grid' | 'bar_chart' | 'table';
  title?: string;
  items?: { label: string; value: string }[];
  data?: { label: string; value: number }[];
  columns?: Array<string | { key: string; label: string }>;
  rows?: Array<any[] | Record<string, any>>;
}

export interface AgentPlanStep {
  step: number;
  tool: string;
  status: string;
  cached?: boolean;
  parallel?: boolean;
  duration_ms?: number;
  summary?: string;
}

export interface AgentMetrics {
  model_route?: string;
  complexity?: string;
  provider?: string;
  model?: string | null;
  llm_calls?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  estimated_tokens_saved?: number;
  tool_calls?: number;
  parallel_batches?: number;
  cache_hits?: number;
  latency_ms?: number;
  deterministic?: boolean;
}

export interface ProactiveAlert {
  id: string;
  category: string;
  severity: 'critical' | 'high' | 'medium' | 'info';
  title: string;
  what_detected: string;
  why_it_matters: string;
  financial_impact: string;
  recommended_action: string;
  executable_prompt: string;
  auto_fixable?: boolean;
}

export interface AgentAttachment {
  kind: 'image' | 'file';
  name: string;
  mimeType?: string;
  data?: string;
  text?: string;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status?: 'streaming' | 'completed' | 'partial' | 'error' | 'cancelled';
  error_code?: string | null;
  error_message?: string | null;
  retry_prompt?: string | null;
  spoken_reply?: string;
  attachment_name?: string;
  provider?: string;
  model?: string | null;
  credential_source?: string | null;
  executed_tools?: AgentToolLog[];
  plan?: AgentPlanStep[];
  metrics?: AgentMetrics;
  artifacts?: AgentArtifact[];
  visuals?: AgentVisual[];
  citations?: AgentCitation[];
  actions?: AgentAction[];
  pending_confirmation?: AgentConfirmation | null;
  suggestions?: string[];
  /** The turn this answer belongs to. Retry sends the same id, so the hub never runs one turn's changes twice. */
  client_turn_id?: string | null;
  /** The hub returned the saved answer instead of running the turn again. */
  replayed?: boolean;
  /** Set when the user's own key failed and Auto mode answered with Magida Managed AI instead. */
  credential_notice?: { kind: string; message: string } | null;
  created_at: string;
}

interface ChatThread {
  id: string;
  title: string;
  updated_at: string;
  messages: AgentMessage[];
  server_synced?: boolean;
  messages_loaded?: boolean;
  provider?: string | null;
  model?: string | null;
  credential_mode?: string | null;
}

interface ProviderModelInfo {
  id: string;
  name: string;
  tier: string;
  context_window: number;
  max_output_tokens: number;
  capabilities: {
    streaming?: boolean;
    nativeTools?: boolean;
    jsonMode?: boolean;
    vision?: boolean;
    googleSearch?: boolean;
  };
}

interface MaskedCredentialInfo {
  id: number | null;
  scope: 'user' | 'store';
  provider: string;
  label?: string | null;
  key_masked: string;
  default_model?: string | null;
  validation_status: string;
  validation_error?: string | null;
  last_validated_at?: string | null;
}

interface ProviderCatalogItem {
  id: string;
  name: string;
  primary_tier: boolean;
  key_prefix_hint: string;
  docs_url: string;
  default_model: string;
  supports_vision: boolean;
  supports_streaming: boolean;
  platform_available: boolean;
  platform_healthy: boolean;
  platform_default_model: string;
  user_byok: MaskedCredentialInfo | null;
  store_byok: MaskedCredentialInfo | null;
  byok_configured: boolean;
  available_in_auto: boolean;
  models: ProviderModelInfo[];
}

interface UserAiPreferences {
  credential_mode: 'auto' | 'platform' | 'byok';
  preferred_provider: string | null;
  preferred_model: string | null;
  fallback_enabled: boolean;
}

interface ProviderOverview {
  preferences: UserAiPreferences;
  platform_ai_available: boolean;
  byok_ai_available: boolean;
  providers: ProviderCatalogItem[];
}

interface ActiveStreamMeta {
  phase: 'preparing' | 'thinking' | 'tool' | 'streaming';
  activeTool?: string;
}

interface SkillItem {
  id: string;
  category: string;
  name: string;
  description: string;
}

interface PoolSnapshot {
  gemini: { totalKeys: number; healthyKeys: number; models?: string[] };
  groq: { totalKeys: number; healthyKeys: number; models?: string[] };
  openrouter?: { totalKeys: number; healthyKeys: number; models?: string[] };
  cerebras?: { totalKeys: number; healthyKeys: number; models?: string[] };
  mistral?: { totalKeys: number; healthyKeys: number; models?: string[] };
  github?: { totalKeys: number; healthyKeys: number; models?: string[] };
  storeKeys?: { gemini: number; groq: number };
  stats: {
    keyRotations: number;
    modelFallbacks?: number;
    totalRequests: number;
    totalTokens?: number;
    deterministicZeroToken?: number;
    fastRouted?: number;
    reasoningRouted?: number;
    avgLatencyMs?: number;
  };
}

interface StoreMemoryItem {
  memory_key: string;
  memory_value: string;
  updated_at?: string;
}

const HERO_PILLS: { icon: React.ComponentType<{ size?: number | string; className?: string }>; labelKey: TranslationKey; promptKey: TranslationKey }[] = [
  { icon: Sparkles, labelKey: 'agent.pillDailyPrep', promptKey: 'agent.qDailyPrep' },
  { icon: TrendingDown, labelKey: 'agent.pillProfitLeaks', promptKey: 'agent.qProfitLeaks' },
  { icon: Package, labelKey: 'agent.pillReplenish', promptKey: 'agent.qReplenishPlan' },
  { icon: Users, labelKey: 'agent.pillCollectDebt', promptKey: 'agent.qCollectDebt' },
  { icon: Sliders, labelKey: 'agent.pillOptimizePrice', promptKey: 'agent.qOptimizePrice' },
];

const SKILL_PROMPTS: Record<string, TranslationKey> = {
  executive: 'agent.qDailyPrep',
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

/**
 * The steps under an answer, one per activity: three product searches read as
 * "Looking up products ×3", not three chips. A step failed if any of its
 * tool calls failed, and is still running while any of them is.
 */
function groupAgentSteps(tools: AgentToolLog[] | undefined) {
  const groups: { activity: string; status: string; tools: string[]; count: number }[] = [];
  for (const tl of tools || []) {
    const activity = toolActivity(tl.tool);
    let group = groups.find((g) => g.activity === activity);
    if (!group) {
      group = { activity, status: 'ok', tools: [], count: 0 };
      groups.push(group);
    }
    group.count += 1;
    if (!group.tools.includes(tl.tool)) group.tools.push(tl.tool);
    if (tl.status === 'error') group.status = 'error';
    else if (tl.status === 'running' && group.status !== 'error') group.status = 'running';
  }
  return groups;
}

function downloadArtifact(artifact: AgentArtifact) {
  const blob = new Blob([artifact.content], { type: artifact.mime_type || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = artifact.filename || 'magida-document';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The print window shares this app's origin (and so its saved session), so the
// document it shows may not run scripts. The hub escapes everything it puts in
// a document; this policy holds even if some content ever slipped through.
const PRINT_WINDOW_CSP =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:\">";

function withPrintPolicy(html: string): string {
  const content = String(html || '');
  if (/<head[^>]*>/i.test(content)) return content.replace(/<head[^>]*>/i, (tag) => `${tag}${PRINT_WINDOW_CSP}`);
  return `${PRINT_WINDOW_CSP}${content}`;
}

function printHtmlArtifact(artifact: AgentArtifact) {
  const win = window.open('', '_blank', 'width=900,height=700');
  if (!win) {
    downloadArtifact(artifact);
    return;
  }
  win.document.open();
  win.document.write(withPrintPolicy(artifact.content));
  win.document.close();
  win.focus();
  setTimeout(() => {
    try {
      win.print();
    } catch {}
  }, 350);
}

const PREVIEW_BOX =
  'rounded-xl bg-white/80 dark:bg-stone-900/80 border border-amber-200/60 dark:border-amber-800/50 p-2 space-y-1 text-[11px]';

function previewLabel(key: string): string {
  const k = key.replace(/_/g, ' ').trim();
  return k.charAt(0).toUpperCase() + k.slice(1);
}

function previewValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') return Number.isFinite(v) ? v.toLocaleString() : String(v);
  if (typeof v === 'boolean') return v ? '✓' : '✗';
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 80);
  return String(v);
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * What an approval would change, in whatever shape the tool described it:
 * label/value fields, a list of rows (old → new prices, purchase orders), a
 * before/after pair, or a plain record (a new staff member, store settings).
 */
function ConfirmationPreview({ preview }: { preview: unknown }) {
  const rowClass = 'flex items-start justify-between gap-2 text-stone-700 dark:text-stone-200';
  const pv: any = preview;
  if (!pv || typeof pv !== 'object') return null;

  if (isPlainRecord(pv) && Array.isArray(pv.fields)) {
    const fields = (pv.fields as any[]).slice(0, 8);
    if (fields.length === 0) return null;
    return (
      <div className={PREVIEW_BOX}>
        {fields.map((f, i) => (
          <div key={i} className={rowClass}>
            <span className="font-medium shrink-0">{previewLabel(String(f?.label ?? ''))}</span>
            <span className="font-mono font-semibold text-right break-all">{previewValue(f?.value)}</span>
          </div>
        ))}
      </div>
    );
  }

  const list: unknown[] | null = Array.isArray(pv) ? pv : isPlainRecord(pv) && Array.isArray(pv.changes) ? pv.changes : null;
  if (list) {
    const items = list.filter(isPlainRecord).slice(0, 8);
    if (items.length === 0) return null;
    return (
      <div className={PREVIEW_BOX}>
        {items.map((item, i) => {
          const title = item.name ?? item.product ?? item.supplier ?? item.device_name ?? null;
          if ('old_price' in item && 'new_price' in item) {
            return (
              <div key={i} className={rowClass}>
                <span className="truncate font-medium">{previewValue(title)}</span>
                <span className="font-mono font-semibold shrink-0">
                  {previewValue(item.old_price)} → {previewValue(item.new_price)}
                </span>
              </div>
            );
          }
          const rest = Object.entries(item)
            .filter(([k, v]) => v !== title && !['name', 'product', 'supplier', 'device_name'].includes(k) && typeof v !== 'object')
            .slice(0, 3)
            .map(([k, v]) => `${previewLabel(k)}: ${previewValue(v)}`)
            .join(' · ');
          return (
            <div key={i} className={rowClass}>
              <span className="truncate font-medium">{previewValue(title)}</span>
              <span className="font-mono text-right shrink-0">{rest}</span>
            </div>
          );
        })}
        {list.length > items.length && <div className="text-stone-500">+{list.length - items.length}</div>}
      </div>
    );
  }

  if (isPlainRecord(pv) && isPlainRecord(pv.after)) {
    const before = isPlainRecord(pv.before) ? pv.before : {};
    const keys = Object.keys(pv.after).slice(0, 8);
    return (
      <div className={PREVIEW_BOX}>
        {typeof before.name === 'string' && <div className="font-medium text-stone-700 dark:text-stone-200">{before.name}</div>}
        {keys.map((k) => (
          <div key={k} className={rowClass}>
            <span className="font-medium shrink-0">{previewLabel(k)}</span>
            <span className="font-mono font-semibold text-right">
              {k in before ? `${previewValue(before[k])} → ` : ''}
              {previewValue((pv.after as Record<string, unknown>)[k])}
            </span>
          </div>
        ))}
      </div>
    );
  }

  if (isPlainRecord(pv)) {
    const entries = Object.entries(pv)
      .filter(([k, v]) => k !== 'reason' && v !== null && v !== undefined && typeof v !== 'object')
      .slice(0, 8);
    if (entries.length === 0) return null;
    return (
      <div className={PREVIEW_BOX}>
        {entries.map(([k, v]) => (
          <div key={k} className={rowClass}>
            <span className="font-medium shrink-0">{previewLabel(k)}</span>
            <span className="font-mono font-semibold text-right break-all">{previewValue(v)}</span>
          </div>
        ))}
      </div>
    );
  }
  return null;
}

/** Turns the hub's saved rows into chat messages, offering Retry on answers that did not finish. */
function mapServerMessages(rows: any[]): AgentMessage[] {
  let lastUserText = '';
  return rows.map((m) => {
    const role: AgentMessage['role'] = m.role === 'assistant' ? 'assistant' : 'user';
    const status: AgentMessage['status'] = m.status || 'completed';
    if (role === 'user') lastUserText = String(m.content || '');
    const unfinished = status === 'error' || status === 'partial' || status === 'cancelled';
    return {
      id: `srv-${m.id}`,
      role,
      content: String(m.content || ''),
      status,
      error_code: m.error_code || null,
      error_message: m.error_message || null,
      retry_prompt: role === 'assistant' && unfinished && lastUserText ? lastUserText : null,
      provider: m.provider || undefined,
      model: m.model || null,
      credential_source: m.credential_source || null,
      client_turn_id: m.client_turn_id || null,
      executed_tools: Array.isArray(m.tool_calls)
        ? m.tool_calls.map((tc: any) => ({
            tool: tc.name || tc.tool || 'tool',
            status: tc.status || (tc.ok === false ? 'error' : 'ok'),
            summary: tc.summary,
          }))
        : [],
      artifacts: Array.isArray(m.artifacts) ? m.artifacts : [],
      created_at: m.created_at || new Date().toISOString(),
    };
  });
}

/** The saved row for a message shown here: by its row id, or by its turn id for an answer started on this screen. */
function findServerRow(rows: any[], msg: AgentMessage): any | null {
  if (msg.id.startsWith('srv-')) return rows.find((r) => `srv-${r.id}` === msg.id) || null;
  const turnId = msg.client_turn_id || (msg.id.startsWith('a-') ? msg.id.slice(2) : null);
  if (!turnId) return null;
  return rows.find((r) => r.role === 'assistant' && r.client_turn_id === turnId) || null;
}

function loadThreads(threadsKey: string, legacyKey: string): ChatThread[] {
  try {
    const raw = localStorage.getItem(threadsKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
    // Migrate single-thread legacy history cleanly if present
    const legacy = localStorage.getItem(legacyKey);
    if (legacy) {
      const msgs = JSON.parse(legacy) as AgentMessage[];
      if (Array.isArray(msgs) && msgs.length > 0) {
        const firstUser = msgs.find((m) => m.role === 'user');
        return [
          {
            id: `chat-migrated-${Date.now()}`,
            title: (firstUser?.content || 'Previous chat').slice(0, 48),
            updated_at: msgs[msgs.length - 1]?.created_at || new Date().toISOString(),
            messages: msgs,
          },
        ];
      }
    }
  } catch {}
  return [];
}

function groupThreadsByDate(threads: ChatThread[]): { key: TranslationKey; items: ChatThread[] }[] {
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  const startLast7 = startToday - 7 * 86_400_000;

  const today: ChatThread[] = [];
  const yesterday: ChatThread[] = [];
  const last7: ChatThread[] = [];
  const older: ChatThread[] = [];

  for (const th of threads) {
    const ts = Date.parse(th.updated_at) || 0;
    if (ts >= startToday) today.push(th);
    else if (ts >= startYesterday) yesterday.push(th);
    else if (ts >= startLast7) last7.push(th);
    else older.push(th);
  }

  const out: { key: TranslationKey; items: ChatThread[] }[] = [];
  if (today.length) out.push({ key: 'agent.groupToday', items: today });
  if (yesterday.length) out.push({ key: 'agent.groupYesterday', items: yesterday });
  if (last7.length) out.push({ key: 'agent.groupLast7', items: last7 });
  if (older.length) out.push({ key: 'agent.groupOlder', items: older });
  return out;
}

export function AgentChatPanel({
  compact = false,
  onNavigate,
  onOpenBriefing,
  externalPrompt,
}: {
  compact?: boolean;
  onNavigate?: () => void;
  onOpenBriefing?: () => void;
  externalPrompt?: { text: string; id: number } | null;
}) {
  const { store, user } = useAuth();
  const { language, t } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  const storeId = store?.id || 1;
  const userId = user?.id || 0;
  // Scope local conversation cache by BOTH storeId and userId so shared shop terminals never leak chats across users
  const threadsKey = `magida_agent_threads_${storeId}_${userId}`;
  const legacyKey = `magida_agent_history_${storeId}_${userId}`;

  const [threads, setThreads] = useState<ChatThread[]>(() => loadThreads(threadsKey, legacyKey));
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    () => !compact && (typeof window === 'undefined' || window.innerWidth >= 768)
  );
  const [chatSearch, setChatSearch] = useState('');

  const [input, setInput] = useState('');
  const [attachment, setAttachment] = useState<AgentAttachment | null>(null);
  const [activeStreams, setActiveStreams] = useState<Record<string, ActiveStreamMeta>>({});
  const [confirmBusyId, setConfirmBusyId] = useState<string | null>(null);

  const [activeModal, setActiveModal] = useState<'none' | 'pool' | 'memories' | 'skills'>('none');
  const [pool, setPool] = useState<PoolSnapshot | null>(null);
  const [providerOverview, setProviderOverview] = useState<ProviderOverview | null>(null);
  const [selectedConfigProvider, setSelectedConfigProvider] = useState<string>('openai');
  const [byokKeyInput, setByokKeyInput] = useState('');
  const [byokScope, setByokScope] = useState<'user' | 'store'>('user');
  const [validatingKey, setValidatingKey] = useState(false);
  const [validationFeedback, setValidationFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [savingByok, setSavingByok] = useState(false);
  const [removingByok, setRemovingByok] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);

  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [skillQuery, setSkillQuery] = useState('');
  const [memories, setMemories] = useState<StoreMemoryItem[]>([]);
  const [proactiveAlerts, setProactiveAlerts] = useState<ProactiveAlert[]>([]);
  const [proactiveLoading, setProactiveLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState(true);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  // Which answers show their technical details (the AI that answered, tokens,
  // time). Hidden by default: a shop owner reads the answer, not the telemetry.
  const [detailsShown, setDetailsShown] = useState<Set<string>>(() => new Set());
  const toggleDetails = useCallback((id: string) => {
    setDetailsShown((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const recognitionRef = useRef<any>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastExternalPromptId = useRef<number>(0);
  const streamControllersRef = useRef<Map<string, AbortController>>(new Map());
  const mountedRef = useRef(true);
  // Conversations with a send in progress. State updates land a render later,
  // so a double tap or Enter pressed twice would otherwise send the message twice.
  const sendLocksRef = useRef<Set<string>>(new Set());
  // Attachments by turn, so Retry sends the same photo or file again.
  const turnAttachmentsRef = useRef<Map<string, AgentAttachment>>(new Map());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const ctrl of streamControllersRef.current.values()) {
        try {
          ctrl.abort();
        } catch {}
      }
      streamControllersRef.current.clear();
    };
  }, []);

  const activeThread = useMemo(
    () => (activeThreadId ? threads.find((th) => th.id === activeThreadId) || null : null),
    [threads, activeThreadId]
  );
  const messages = activeThread?.messages || [];
  const activeStream = activeThreadId ? activeStreams[activeThreadId] || null : null;
  const loading = Boolean(activeStream);

  const speechSupported =
    typeof window !== 'undefined' &&
    Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

  const stopSpeaking = useCallback(() => {
    if (ttsSupported) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    setSpeakingMsgId(null);
  }, [ttsSupported]);

  const speakText = useCallback(
    (text: string, msgId: string) => {
      // Read the words, not the Markdown marks ("asterisk asterisk…").
      const spoken = markdownToPlainText(text);
      if (!ttsSupported || !spoken.trim()) return;
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(spoken);
        utter.lang = language === 'fr' ? 'fr-FR' : 'en-US';
        utter.rate = 1.04;
        utter.onend = () => setSpeakingMsgId((cur) => (cur === msgId ? null : cur));
        utter.onerror = () => setSpeakingMsgId((cur) => (cur === msgId ? null : cur));
        setSpeakingMsgId(msgId);
        window.speechSynthesis.speak(utter);
      } catch {
        setSpeakingMsgId(null);
      }
    },
    [ttsSupported, language]
  );

  useEffect(() => () => stopSpeaking(), [stopSpeaking]);

  // Reload threads when user switches store or account
  useEffect(() => {
    setThreads(loadThreads(threadsKey, legacyKey));
    setActiveThreadId(null);
  }, [threadsKey, legacyKey]);

  // Persist threads slimly to user+store-scoped localStorage
  useEffect(() => {
    try {
      const slim = threads.slice(0, 30).map((th) => ({
        ...th,
        messages: th.messages.slice(-25).map((m) => ({
          ...m,
          artifacts: m.artifacts?.slice(0, 2),
        })),
      }));
      localStorage.setItem(threadsKey, JSON.stringify(slim));
    } catch {}
  }, [threads, threadsKey]);

  // Auto-scroll conversation on new messages or streaming chunks
  const lastMsgLen = messages[messages.length - 1]?.content?.length || 0;
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages.length, lastMsgLen, loading]);

  const loadPoolStatus = useCallback(async () => {
    try {
      const res = await api.get<PoolSnapshot>('/agent/status', { timeout: 6000, noRetry: true });
      if (mountedRef.current) setPool(res);
    } catch {}
  }, []);

  const loadProviders = useCallback(async () => {
    try {
      const res = await api.get<ProviderOverview>('/agent/providers', { timeout: 6000, noRetry: true });
      if (!mountedRef.current || !res) return;
      setProviderOverview(res);
      if (res.preferences?.preferred_provider) {
        setSelectedConfigProvider(res.preferences.preferred_provider);
      }
    } catch {}
  }, []);

  const loadServerConversations = useCallback(async () => {
    try {
      const res = await api.get<{
        conversations: Array<{
          id: string;
          title: string;
          provider?: string | null;
          model?: string | null;
          credential_mode?: string | null;
          updated_at: string;
        }>;
      }>('/agent/conversations?limit=30', { timeout: 6000, noRetry: true });
      if (!mountedRef.current || !Array.isArray(res?.conversations)) return;
      setThreads((prev) => {
        const byId = new Map(prev.map((th) => [th.id, th]));
        for (const srv of res.conversations) {
          const existing = byId.get(srv.id);
          if (existing) {
            byId.set(srv.id, {
              ...existing,
              title: srv.title || existing.title,
              provider: srv.provider ?? existing.provider,
              model: srv.model ?? existing.model,
              credential_mode: srv.credential_mode ?? existing.credential_mode,
              updated_at: srv.updated_at || existing.updated_at,
              server_synced: true,
            });
          } else {
            byId.set(srv.id, {
              id: srv.id,
              title: srv.title || 'New conversation',
              updated_at: srv.updated_at || new Date().toISOString(),
              messages: [],
              server_synced: true,
              messages_loaded: false,
              provider: srv.provider || null,
              model: srv.model || null,
              credential_mode: srv.credential_mode || null,
            });
          }
        }
        return [...byId.values()].sort((a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0));
      });
    } catch {}
  }, []);

  const selectThread = useCallback(
    async (thread: ChatThread) => {
      setActiveThreadId(thread.id);
      if (compact || (typeof window !== 'undefined' && window.innerWidth < 768)) {
        setSidebarOpen(false);
      }
      if (thread.server_synced && !thread.messages_loaded) {
        try {
          const res = await api.get<{
            conversation: { id: string; title: string; provider?: string | null; model?: string | null; credential_mode?: string | null; updated_at: string };
            messages: Array<any>;
          }>(`/agent/conversations/${encodeURIComponent(thread.id)}`, { timeout: 8000, noRetry: true });
          if (!mountedRef.current || !res?.messages) return;
          const mapped = mapServerMessages(res.messages);
          setThreads((prev) =>
            prev.map((th) =>
              th.id === thread.id
                ? {
                    ...th,
                    title: res.conversation?.title || th.title,
                    provider: res.conversation?.provider ?? th.provider,
                    model: res.conversation?.model ?? th.model,
                    credential_mode: res.conversation?.credential_mode ?? th.credential_mode,
                    messages: mapped,
                    messages_loaded: true,
                  }
                : th
            )
          );
        } catch {}
      }
    },
    [compact]
  );

  // An answer can be running on the hub without this screen watching it: after
  // a page reload, when it was started on another device, or when the hub said
  // the message is already being answered. Check the hub until it finishes,
  // instead of showing "Thinking..." for ever.
  const watchingHub = Boolean(
    activeThreadId && !activeStream && messages.some((m) => m.role === 'assistant' && m.status === 'streaming')
  );
  useEffect(() => {
    if (!watchingHub || !activeThreadId) return;
    const threadId = activeThreadId;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = Date.now();
    const check = async () => {
      let rows: any[] | null = null;
      try {
        const res = await api.get<{ messages: any[] }>(`/agent/conversations/${encodeURIComponent(threadId)}`, {
          timeout: 8000,
          noRetry: true,
        });
        rows = Array.isArray(res?.messages) ? res.messages : [];
      } catch (err: any) {
        // The hub has no such conversation: the turn never reached it.
        if (err?.status === 404) rows = [];
      }
      if (stopped || !mountedRef.current) return;
      if (rows) {
        const mapped = mapServerMessages(rows);
        setThreads((prev) =>
          prev.map((th) => {
            if (th.id !== threadId) return th;
            let changed = false;
            const nextMessages = th.messages.map((m) => {
              if (m.role !== 'assistant' || m.status !== 'streaming') return m;
              const row = findServerRow(rows!, m);
              if (row?.status === 'streaming') return m;
              changed = true;
              if (!row) {
                const prevUser = [...th.messages].slice(0, th.messages.indexOf(m)).reverse().find((x) => x.role === 'user');
                return {
                  ...m,
                  status: 'error' as const,
                  error_code: 'interrupted',
                  content: m.content || t('agent.turnInterrupted'),
                  retry_prompt: prevUser?.content || null,
                };
              }
              const saved = mapped[rows!.indexOf(row)];
              return { ...m, ...saved, id: m.id, client_turn_id: row.client_turn_id || m.client_turn_id || null };
            });
            return changed ? { ...th, messages: nextMessages } : th;
          })
        );
      }
      // Every 2.5 s for the first minute, then every 5 s.
      timer = setTimeout(check, Date.now() - startedAt < 60_000 ? 2500 : 5000);
    };
    timer = setTimeout(check, 600);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [watchingHub, activeThreadId, t]);

  const loadMemories = useCallback(async () => {
    try {
      const res = await api.get<{ memories: StoreMemoryItem[] }>('/agent/memories', { timeout: 6000, noRetry: true });
      if (mountedRef.current) setMemories(Array.isArray(res?.memories) ? res.memories : []);
    } catch {}
  }, []);

  const loadSkills = useCallback(async () => {
    try {
      const res = await api.get<{ skills: SkillItem[] }>('/agent/skills', { timeout: 6000, noRetry: true });
      if (mountedRef.current && Array.isArray(res?.skills)) setSkills(res.skills);
    } catch {}
  }, []);

  const loadProactiveAlerts = useCallback(
    async (refresh = false) => {
      setProactiveLoading(true);
      try {
        const res = await api.get<{ alerts: ProactiveAlert[] }>(
          `/agent/proactive?language=${encodeURIComponent(language)}${refresh ? '&refresh=1' : ''}`,
          { timeout: 8000, noRetry: true }
        );
        if (mountedRef.current && Array.isArray(res?.alerts)) setProactiveAlerts(res.alerts);
      } catch {
        // Offline or unavailable — fail quietly
      } finally {
        if (mountedRef.current) setProactiveLoading(false);
      }
    },
    [language]
  );

  // Hydrate providers, status, server conversations, memory count & proactive alerts on mount/user change
  useEffect(() => {
    void loadPoolStatus();
    void loadProviders();
    void loadServerConversations();
    void loadMemories();
    void loadProactiveAlerts(false);
  }, [loadPoolStatus, loadProviders, loadServerConversations, loadMemories, loadProactiveAlerts, storeId, userId]);

  useEffect(() => {
    if (activeModal === 'pool') {
      void loadPoolStatus();
      void loadProviders();
    }
    if (activeModal === 'memories') void loadMemories();
    if (activeModal === 'skills' && skills.length === 0) void loadSkills();
  }, [activeModal, loadPoolStatus, loadProviders, loadMemories, loadSkills, skills.length]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && activeModal !== 'none') setActiveModal('none');
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeModal]);

  const totalCloudKeys = useMemo(() => {
    if (providerOverview) {
      if (providerOverview.platform_ai_available || providerOverview.byok_ai_available) return 1;
    }
    if (!pool) return null;
    return (
      (pool.gemini?.totalKeys || 0) +
      (pool.groq?.totalKeys || 0) +
      (pool.openrouter?.totalKeys || 0) +
      (pool.cerebras?.totalKeys || 0) +
      (pool.mistral?.totalKeys || 0) +
      (pool.github?.totalKeys || 0) +
      (pool.storeKeys?.gemini || 0) +
      (pool.storeKeys?.groq || 0)
    );
  }, [pool, providerOverview]);

  const handleUpdatePreferences = async (patch: Partial<UserAiPreferences>) => {
    if (savingPrefs) return;
    setSavingPrefs(true);
    try {
      const res = await api.put<{ ok: boolean; preferences: UserAiPreferences }>(
        '/agent/preferences',
        patch,
        { timeout: 8000, noRetry: true }
      );
      if (res?.preferences) {
        setProviderOverview((prev) => (prev ? { ...prev, preferences: res.preferences } : prev));
        // If user is mid-conversation, update conversation metadata too so switching providers preserves full continuity
        if (activeThreadId && activeThread?.server_synced) {
          void api
            .patch(`/agent/conversations/${encodeURIComponent(activeThreadId)}`, {
              provider: res.preferences.preferred_provider,
              model: res.preferences.preferred_model,
              credential_mode: res.preferences.credential_mode,
            })
            .catch(() => {});
        }
        toast.success(t('agent.prefsSaved'));
      }
    } catch (err: any) {
      toast.error(err?.message || t('agent.error'));
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleValidateByok = async () => {
    const cleanKey = byokKeyInput.trim();
    if (!cleanKey || validatingKey) return;
    setValidatingKey(true);
    setValidationFeedback(null);
    try {
      const res = await api.post<{ ok: boolean; model?: string; latency_ms?: number; error?: string }>(
        `/agent/credentials/${encodeURIComponent(selectedConfigProvider)}/validate`,
        { api_key: cleanKey },
        { timeout: 15_000, noRetry: true }
      );
      if (res.ok) {
        setValidationFeedback({
          ok: true,
          text: t('agent.byokValidSuccess', { model: res.model || selectedConfigProvider, ms: res.latency_ms || 0 }),
        });
      } else {
        setValidationFeedback({ ok: false, text: res.error || t('agent.error') });
      }
    } catch (err: any) {
      setValidationFeedback({ ok: false, text: err?.message || t('agent.error') });
    } finally {
      setValidatingKey(false);
    }
  };

  const handleSaveByok = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanKey = byokKeyInput.trim();
    if (!cleanKey || savingByok) return;
    setSavingByok(true);
    setValidationFeedback(null);
    const meta = providerOverview?.providers.find((p) => p.id === selectedConfigProvider);
    try {
      await api.put(
        `/agent/credentials/${encodeURIComponent(selectedConfigProvider)}`,
        {
          api_key: cleanKey,
          scope: user?.role === 'admin' ? byokScope : 'user',
          validate: true,
        },
        { timeout: 18_000, noRetry: true }
      );
      setByokKeyInput('');
      setValidationFeedback({ ok: true, text: t('agent.byokSaved', { provider: meta?.name || selectedConfigProvider }) });
      toast.success(t('agent.byokSaved', { provider: meta?.name || selectedConfigProvider }));
      await Promise.all([loadProviders(), loadPoolStatus()]);
    } catch (err: any) {
      const msg = err?.message || t('agent.error');
      setValidationFeedback({ ok: false, text: msg });
      toast.error(msg);
    } finally {
      setSavingByok(false);
    }
  };

  const handleRemoveByok = async (providerId: string, scope: 'user' | 'store') => {
    if (removingByok) return;
    setRemovingByok(true);
    setValidationFeedback(null);
    const meta = providerOverview?.providers.find((p) => p.id === providerId);
    try {
      await api.del(`/agent/credentials/${encodeURIComponent(providerId)}?scope=${scope}`, {
        timeout: 8000,
        noRetry: true,
      });
      toast.success(t('agent.byokRemoved', { provider: meta?.name || providerId }));
      await Promise.all([loadProviders(), loadPoolStatus()]);
    } catch (err: any) {
      toast.error(err?.message || t('agent.error'));
    } finally {
      setRemovingByok(false);
    }
  };

  const handleDeleteMemory = async (key: string) => {
    try {
      await api.del(`/agent/memories/${encodeURIComponent(key)}`, { timeout: 6000, noRetry: true });
      setMemories((prev) => prev.filter((m) => m.memory_key !== key));
      toast.success(t('agent.memoryDeleted'));
    } catch (err: any) {
      toast.error(err?.message || t('agent.error'));
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.type.startsWith('image/')) {
      if (file.size > 5 * 1024 * 1024) {
        toast.error(t('agent.attachTooLarge'));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setAttachment({
            kind: 'image',
            name: file.name,
            mimeType: file.type || 'image/jpeg',
            data: reader.result,
          });
        }
      };
      reader.readAsDataURL(file);
    } else {
      if (file.size > 100 * 1024) {
        toast.error(t('agent.attachTooLarge'));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setAttachment({
            kind: 'file',
            name: file.name,
            text: reader.result,
          });
        }
      };
      reader.readAsText(file);
    }
  };

  const appendMessageToThread = useCallback((threadId: string, msg: AgentMessage, titleHint?: string) => {
    const nowIso = msg.created_at || new Date().toISOString();
    setThreads((prev) => {
      const idx = prev.findIndex((th) => th.id === threadId);
      if (idx === -1) {
        const next: ChatThread = {
          id: threadId,
          title: (titleHint || msg.content || 'Chat').slice(0, 52),
          updated_at: nowIso,
          messages: [msg],
        };
        return [next, ...prev];
      }
      const existing = prev[idx];
      const updated: ChatThread = {
        ...existing,
        updated_at: nowIso,
        messages: [...existing.messages, msg],
      };
      const rest = prev.filter((_, i) => i !== idx);
      return [updated, ...rest];
    });
  }, []);

  const updateMessageInThread = useCallback(
    (threadId: string, msgId: string, updater: (m: AgentMessage) => AgentMessage) => {
      setThreads((prev) =>
        prev.map((th) =>
          th.id !== threadId
            ? th
            : {
                ...th,
                updated_at: new Date().toISOString(),
                messages: th.messages.map((m) => (m.id === msgId ? updater(m) : m)),
              }
        )
      );
    },
    []
  );

  const remapThreadId = useCallback((oldId: string, newId: string) => {
    if (!newId || oldId === newId) return;
    setThreads((prev) =>
      prev.map((th) => (th.id === oldId ? { ...th, id: newId, server_synced: true, messages_loaded: true } : th))
    );
    setActiveThreadId((cur) => (cur === oldId ? newId : cur));
    setActiveStreams((prev) => {
      if (!prev[oldId]) return prev;
      const next = { ...prev, [newId]: prev[oldId] };
      delete next[oldId];
      return next;
    });
    const ctrl = streamControllersRef.current.get(oldId);
    if (ctrl) {
      streamControllersRef.current.delete(oldId);
      streamControllersRef.current.set(newId, ctrl);
    }
  }, []);

  const stopGeneration = useCallback((threadId: string | null) => {
    if (!threadId) return;
    const ctrl = streamControllersRef.current.get(threadId);
    if (ctrl) {
      try {
        ctrl.abort();
      } catch {}
      streamControllersRef.current.delete(threadId);
    }
    setActiveStreams((prev) => {
      if (!prev[threadId]) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
  }, []);

  const sendMessage = useCallback(
    async (text: string, opts?: { voiceTriggered?: boolean; retryOf?: AgentMessage }) => {
      const clean = text.trim();
      const retryOf = opts?.retryOf && opts.retryOf.role === 'assistant' ? opts.retryOf : null;
      // Retry sends the same turn again, so the hub can tell it apart from a new
      // request: it shows a finished answer, or runs again one that changed nothing.
      const retryTurnId = retryOf?.client_turn_id || null;
      const currentAtt = retryOf
        ? (retryTurnId && turnAttachmentsRef.current.get(retryTurnId)) || null
        : attachment;
      const targetThreadId = activeThreadId || `conv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const lockKey = activeThreadId || '__new__';
      if ((!clean && !currentAtt) || activeStreams[targetThreadId]) return;
      if (sendLocksRef.current.has(lockKey) || sendLocksRef.current.has(targetThreadId)) return;
      sendLocksRef.current.add(lockKey);
      sendLocksRef.current.add(targetThreadId);
      stopSpeaking();

      if (!activeThreadId) setActiveThreadId(targetThreadId);

      const clientTurnId = retryTurnId || `turn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      if (currentAtt) turnAttachmentsRef.current.set(clientTurnId, currentAtt);
      const threadMessages = activeThreadId ? threads.find((th) => th.id === activeThreadId)?.messages || [] : [];
      let botMsgId = `a-${clientTurnId}`;
      let priorMessages = threadMessages;

      if (retryOf && retryTurnId && threadMessages.some((m) => m.id === retryOf.id)) {
        // Answer the same turn again in place: no second copy of the question.
        botMsgId = retryOf.id;
        const at = threadMessages.findIndex((m) => m.id === retryOf.id);
        const questionAt = at > 0 && threadMessages[at - 1].role === 'user' ? at - 1 : at;
        priorMessages = threadMessages.slice(0, questionAt);
        updateMessageInThread(targetThreadId, botMsgId, (cur) => ({
          ...cur,
          content: '',
          status: 'streaming',
          error_code: null,
          error_message: null,
          retry_prompt: null,
          executed_tools: [],
          pending_confirmation: null,
          credential_notice: null,
          replayed: false,
          client_turn_id: clientTurnId,
        }));
      } else {
        const userMsg: AgentMessage = {
          id: `u-${clientTurnId}`,
          role: 'user',
          content: clean || currentAtt?.name || '',
          attachment_name: currentAtt?.name,
          client_turn_id: clientTurnId,
          created_at: new Date().toISOString(),
        };
        const botPlaceholder: AgentMessage = {
          id: botMsgId,
          role: 'assistant',
          content: '',
          status: 'streaming',
          executed_tools: [],
          client_turn_id: clientTurnId,
          created_at: new Date().toISOString(),
        };
        appendMessageToThread(targetThreadId, userMsg, clean || currentAtt?.name || t('agent.untitledChat'));
        appendMessageToThread(targetThreadId, botPlaceholder);
      }
      if (!retryOf) {
        setInput('');
        setAttachment(null);
      }

      const controller = new AbortController();
      streamControllersRef.current.set(targetThreadId, controller);
      setActiveStreams((prev) => ({ ...prev, [targetThreadId]: { phase: 'preparing' } }));

      let currentThreadId = targetThreadId;
      let receivedDone = false;

      const applyFinalResponse = (res: any) => {
        receivedDone = true;
        if (res?.conversation_id && res.conversation_id !== currentThreadId) {
          remapThreadId(currentThreadId, res.conversation_id);
          currentThreadId = res.conversation_id;
        }
        updateMessageInThread(currentThreadId, botMsgId, (cur) => ({
          ...cur,
          content: res.reply || cur.content || t('agent.error'),
          status: res.status || 'completed',
          error_code: res.error_code || null,
          error_message: res.error_message || null,
          // A saved answer the hub would not run again (it already changed the
          // store) gets no Retry: retrying would only show it again.
          retry_prompt:
            (res.status === 'error' || res.status === 'partial' || res.status === 'cancelled') && !res.replayed ? clean : null,
          replayed: Boolean(res.replayed),
          client_turn_id: clientTurnId,
          credential_notice: res.credential_notice?.message ? res.credential_notice : null,
          spoken_reply: res.spoken_reply,
          provider: res.provider,
          model: res.model || null,
          credential_source: res.credential_source || null,
          executed_tools: res.executed_tools || cur.executed_tools || [],
          plan: res.plan || [],
          metrics: res.metrics,
          artifacts: res.artifacts || [],
          visuals: res.visuals || [],
          citations: res.citations || [],
          actions: res.actions || [],
          pending_confirmation: mergeConfirmation(cur.pending_confirmation, res.pending_confirmation),
          suggestions: res.suggestions || [],
        }));
        if (opts?.voiceTriggered && voiceReplyEnabled && (res.spoken_reply || res.reply) && res.status !== 'cancelled') {
          speakText(res.spoken_reply || res.reply, botMsgId);
        }
        if (res.executed_tools?.some((tl: any) => tl.tool === 'save_memory' || tl.tool === 'delete_memory')) {
          void loadMemories();
        }
      };

      try {
        // Failed and stopped answers are not context, as on the hub.
        const history = priorMessages
          .filter((m) => m.content.trim() && (m.role === 'user' || m.status === 'completed' || m.status === 'partial' || !m.status))
          .slice(-12)
          .map((m) => ({ role: m.role, content: m.content }));

        const prefs = providerOverview?.preferences;
        const payload = {
          message: clean,
          history,
          current_route: location.pathname,
          language,
          thread_id: targetThreadId,
          conversation_id: targetThreadId,
          client_turn_id: clientTurnId,
          credential_mode: prefs?.credential_mode || undefined,
          provider: prefs?.preferred_provider || undefined,
          model: prefs?.preferred_model || undefined,
          voice_mode: Boolean(opts?.voiceTriggered),
          attachment: currentAtt || undefined,
        };

        const openStream = () => {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            ...buildIdentityHeaders(),
          };
          return {
            sentAuth: headers.Authorization || null,
            response: fetch(`${getApiBase()}/agent/chat/stream`, {
              method: 'POST',
              headers,
              body: JSON.stringify(payload),
              signal: controller.signal,
            }),
          };
        };
        let attempt = openStream();
        let streamResp = await attempt.response;
        // This stream does not go through api.ts, so handle an expired session
        // here the same way: get a fresh token and send once more, or sign out.
        if (streamResp.status === 401 && (await recoverFromUnauthorized(attempt.sentAuth))) {
          attempt = openStream();
          streamResp = await attempt.response;
        }

        const contentType = String(streamResp.headers.get('content-type') || '').toLowerCase();
        if (!streamResp.ok) {
          const errJson = await streamResp.json().catch(() => ({}));
          if (errJson?.code === 'turn_in_progress') {
            // The hub is still answering this very turn (sent again before the
            // first attempt finished): show it as running and let the check
            // above pick up the answer when it lands.
            receivedDone = true;
            updateMessageInThread(currentThreadId, botMsgId, (cur) => ({ ...cur, status: 'streaming' }));
            return;
          }
          throw Object.assign(new Error(errJson?.error || `HTTP ${streamResp.status}`), {
            status: streamResp.status,
            code: errJson?.code || null,
          });
        }

        if (!contentType.includes('text/event-stream') || !streamResp.body) {
          const jsonRes = await streamResp.json();
          applyFinalResponse(jsonRes);
        } else {
          const reader = streamResp.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let buffer = '';

          const processBlock = (block: string) => {
            let evtName = 'message';
            const dataLines: string[] = [];
            for (const line of block.split(/\r?\n/)) {
              if (line.startsWith('event:')) evtName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
            }
            if (dataLines.length === 0) return;
            let data: any;
            try {
              data = JSON.parse(dataLines.join('\n'));
            } catch {
              return;
            }

            if (evtName === 'thinking') {
              setActiveStreams((prev) => ({ ...prev, [currentThreadId]: { phase: 'thinking' } }));
            } else if (evtName === 'tool_start') {
              setActiveStreams((prev) => ({ ...prev, [currentThreadId]: { phase: 'tool', activeTool: data.tool } }));
              updateMessageInThread(currentThreadId, botMsgId, (cur) => ({
                ...cur,
                executed_tools: [...(cur.executed_tools || []), { tool: data.tool, status: 'running' }],
              }));
            } else if (evtName === 'tool_result') {
              updateMessageInThread(currentThreadId, botMsgId, (cur) => {
                const list = [...(cur.executed_tools || [])];
                let idx = -1;
                for (let i = list.length - 1; i >= 0; i--) {
                  if (list[i].tool === data.tool && list[i].status === 'running') {
                    idx = i;
                    break;
                  }
                }
                const updatedTool = { tool: data.tool, status: data.status || 'ok', summary: data.summary };
                if (idx >= 0) list[idx] = updatedTool;
                else list.push(updatedTool);
                return { ...cur, executed_tools: list };
              });
            } else if (evtName === 'delta' && typeof data.text === 'string') {
              setActiveStreams((prev) => ({ ...prev, [currentThreadId]: { phase: 'streaming' } }));
              updateMessageInThread(currentThreadId, botMsgId, (cur) => ({
                ...cur,
                content: cur.content + data.text,
              }));
            } else if (evtName === 'confirmation_required' && data.pending_confirmation) {
              updateMessageInThread(currentThreadId, botMsgId, (cur) => ({
                ...cur,
                pending_confirmation: mergeConfirmation(cur.pending_confirmation, data.pending_confirmation),
              }));
            } else if (evtName === 'done' && data.response) {
              applyFinalResponse(data.response);
            } else if (evtName === 'cancelled') {
              if (data.response) applyFinalResponse({ ...data.response, status: 'cancelled' });
              else {
                receivedDone = true;
                updateMessageInThread(currentThreadId, botMsgId, (cur) => ({
                  ...cur,
                  status: 'cancelled',
                  retry_prompt: clean,
                  content: cur.content || t('agent.statusCancelled'),
                }));
              }
            } else if (evtName === 'error') {
              if (data.response) {
                applyFinalResponse({ ...data.response, status: data.response.status || 'error' });
              } else {
                receivedDone = true;
                updateMessageInThread(currentThreadId, botMsgId, (cur) => ({
                  ...cur,
                  status: cur.content ? 'partial' : 'error',
                  error_code: data.code || 'stream_error',
                  error_message: data.message || t('agent.error'),
                  retry_prompt: clean,
                  content: cur.content || data.message || t('agent.error'),
                }));
              }
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let sepIdx;
            while ((sepIdx = buffer.search(/\r?\n\r?\n/)) !== -1) {
              const block = buffer.slice(0, sepIdx);
              const skip = buffer.slice(sepIdx).startsWith('\r\n\r\n') ? 4 : 2;
              buffer = buffer.slice(sepIdx + skip);
              processBlock(block);
            }
          }
          buffer += decoder.decode();
          if (buffer.trim()) processBlock(buffer);

          if (!receivedDone) {
            // The connection closed before the hub's final message. Retry sends
            // the same turn, so the hub decides whether it is safe to run again.
            updateMessageInThread(currentThreadId, botMsgId, (cur) => ({
              ...cur,
              status: cur.content ? 'partial' : 'error',
              error_code: 'stream_interrupted',
              error_message: t('agent.turnInterrupted'),
              retry_prompt: clean,
              content: cur.content || t('agent.turnInterrupted'),
            }));
          }
        }
      } catch (err: any) {
        const isAbort = err?.name === 'AbortError' || controller.signal.aborted;
        updateMessageInThread(currentThreadId, botMsgId, (cur) => ({
          ...cur,
          status: isAbort ? 'cancelled' : cur.content ? 'partial' : 'error',
          error_code: isAbort ? 'cancelled' : err?.code || cur.error_code || null,
          error_message: isAbort ? null : err?.message || t('agent.error'),
          retry_prompt: clean,
          client_turn_id: clientTurnId,
          content: cur.content || (isAbort ? t('agent.statusCancelled') : err?.message || t('agent.error')),
          provider: isAbort ? cur.provider : cur.provider || 'Error',
        }));
      } finally {
        sendLocksRef.current.delete(lockKey);
        sendLocksRef.current.delete(targetThreadId);
        sendLocksRef.current.delete(currentThreadId);
        streamControllersRef.current.delete(currentThreadId);
        streamControllersRef.current.delete(targetThreadId);
        if (mountedRef.current) {
          setActiveStreams((prev) => {
            const next = { ...prev };
            delete next[currentThreadId];
            delete next[targetThreadId];
            return next;
          });
        }
      }
    },
    [
      attachment,
      activeThreadId,
      activeStreams,
      threads,
      providerOverview,
      appendMessageToThread,
      updateMessageInThread,
      remapThreadId,
      location.pathname,
      language,
      t,
      loadMemories,
      stopSpeaking,
      voiceReplyEnabled,
      speakText,
    ]
  );

  useEffect(() => {
    if (externalPrompt && externalPrompt.id !== lastExternalPromptId.current && externalPrompt.text) {
      lastExternalPromptId.current = externalPrompt.id;
      void sendMessage(externalPrompt.text);
    }
  }, [externalPrompt, sendMessage]);

  async function handleConfirm(msgId: string, conf: AgentConfirmation) {
    if (!activeThreadId) return;
    setConfirmBusyId(msgId);
    try {
      const res = await api.post<{ ok: boolean; summary: string; result: any }>(
        '/agent/confirm',
        { token: conf.token, language },
        { timeout: 25_000, noRetry: true }
      );
      toast.success(t('agent.approved'));
      setThreads((prev) =>
        prev.map((th) =>
          th.id !== activeThreadId
            ? th
            : {
                ...th,
                messages: th.messages.map((m) =>
                  m.id === msgId && m.pending_confirmation
                    ? {
                        ...m,
                        pending_confirmation: { ...m.pending_confirmation, resolved: 'approved' },
                        actions: res.result?.navigate
                          ? [...(m.actions || []), { kind: 'navigate', to: res.result.navigate, label: res.result.navigate }]
                          : m.actions,
                      }
                    : m
                ),
              }
        )
      );
    } catch (err: any) {
      toast.error(err?.message || t('agent.error'));
    } finally {
      setConfirmBusyId(null);
    }
  }

  function handleCancelConfirm(msgId: string) {
    if (!activeThreadId) return;
    setThreads((prev) =>
      prev.map((th) =>
        th.id !== activeThreadId
          ? th
          : {
              ...th,
              messages: th.messages.map((m) =>
                m.id === msgId && m.pending_confirmation
                  ? { ...m, pending_confirmation: { ...m.pending_confirmation, resolved: 'cancelled' } }
                  : m
              ),
            }
      )
    );
    toast.info(t('agent.cancelled'));
  }

  function toggleVoice() {
    if (!speechSupported) return;
    stopSpeaking();
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const rec = new SR();
    rec.lang = language === 'fr' ? 'fr-FR' : 'en-US';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e: any) => {
      const transcript = String(e?.results?.[0]?.[0]?.transcript || '').trim();
      if (transcript) {
        const merged = input.trim() ? `${input.trim()} ${transcript}` : transcript;
        setInput('');
        void sendMessage(merged, { voiceTriggered: true });
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  function startNewChat() {
    setActiveThreadId(null);
    setAttachment(null);
    setInput('');
    if (compact || (typeof window !== 'undefined' && window.innerWidth < 768)) setSidebarOpen(false);
    setTimeout(() => textareaRef.current?.focus(), 40);
  }

  function deleteThread(threadId: string, e: React.MouseEvent) {
    e.stopPropagation();
    stopGeneration(threadId);
    const removed = threads.find((th) => th.id === threadId);
    setThreads((prev) => prev.filter((th) => th.id !== threadId));
    if (activeThreadId === threadId) setActiveThreadId(null);
    void api.del(`/agent/conversations/${encodeURIComponent(threadId)}`, { timeout: 6000, noRetry: true }).catch((err: any) => {
      // Already gone from the hub, or never saved there: nothing to put back.
      if (!removed?.server_synced || err?.status === 404 || !mountedRef.current) return;
      // Otherwise it is still on the hub and would come back on the next
      // visit: show it again now and say the delete did not happen.
      setThreads((prev) =>
        prev.some((th) => th.id === threadId)
          ? prev
          : [...prev, removed].sort((a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0))
      );
      toast.error(t('agent.deleteChatFailed'));
    });
  }

  const filteredThreads = useMemo(() => {
    const q = chatSearch.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (th) =>
        th.title.toLowerCase().includes(q) ||
        th.messages.some((m) => m.content.toLowerCase().includes(q))
    );
  }, [threads, chatSearch]);

  const groupedThreads = useMemo(() => groupThreadsByDate(filteredThreads), [filteredThreads]);

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
    );
  }, [skills, skillQuery]);

  // Personalized time-of-day greeting
  const firstName = (user?.name?.trim().split(/\s+/)[0] || store?.name || 'Admin').slice(0, 24);
  const hour = new Date().getHours();
  const greetKey: TranslationKey =
    hour < 12 ? 'agent.greetMorning' : hour < 18 ? 'agent.greetAfternoon' : 'agent.greetEvening';

  const isHeroEmpty = messages.length === 0;
  const hasCloudKeys = (totalCloudKeys ?? 0) > 0;

  const activeEngineLabel = useMemo(() => {
    const prefs = providerOverview?.preferences;
    if (!prefs) return t('agent.enginePill');
    const provMeta = prefs.preferred_provider
      ? providerOverview?.providers.find((p) => p.id === prefs.preferred_provider)
      : null;
    const modeTag =
      prefs.credential_mode === 'byok'
        ? t('agent.modeByokShort')
        : prefs.credential_mode === 'platform'
          ? t('agent.modePlatform')
          : t('agent.modeAuto');
    if (provMeta) return `${provMeta.name} · ${modeTag}`;
    return `${t('agent.enginePill')} · ${modeTag}`;
  }, [providerOverview, t]);

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage(input);
    }
  };

  // Shared Elevated "Command Deck" Composer (centered in empty hero, docked cleanly in active chat)
  const renderCommandDeck = (heroMode: boolean) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void sendMessage(input);
      }}
      className="w-full"
    >
      <div className="rounded-3xl bg-stone-100/90 dark:bg-stone-800/75 p-1.5 border border-stone-200/80 dark:border-stone-700/70 shadow-sm">
        {/* Top subtle AI Pool status ribbon (shown in hero or non-compact mode) */}
        {heroMode && (
          <div className="flex items-center justify-between gap-2 px-3.5 py-1.5 text-[11px] text-stone-500 dark:text-stone-400">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  hasCloudKeys ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span className="truncate font-medium">
                {hasCloudKeys
                  ? t('agent.ribbonReady', { store: store?.name || 'MAGIDA' })
                  : t('agent.ribbonLocal')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActiveModal('pool')}
              className="tap-target text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline shrink-0"
            >
              {t('agent.ribbonAction')}
            </button>
          </div>
        )}

        {/* Inner Elevated White Composer Card */}
        <div className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200/70 dark:border-stone-700/80 shadow-sm px-3.5 pt-3 pb-2.5 space-y-2">
          {attachment && (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/70 text-[11px] font-medium max-w-full">
              {attachment.kind === 'image' ? (
                <ImageIcon size={12} className="shrink-0" />
              ) : (
                <FileText size={12} className="shrink-0" />
              )}
              <span className="truncate max-w-[200px]">{attachment.name}</span>
              <button
                type="button"
                onClick={() => setAttachment(null)}
                aria-label={t('agent.attachRemove')}
                className="p-0.5 hover:text-rose-600 transition shrink-0"
              >
                <X size={12} />
              </button>
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={heroMode ? 2 : 1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            placeholder={t('agent.askPlaceholder')}
            maxLength={1500}
            className="w-full resize-none bg-transparent outline-none text-sm text-ink-900 dark:text-ink-50 placeholder:text-stone-400 leading-relaxed max-h-32"
          />

          <div className="flex items-center justify-between gap-2 pt-1">
            {/* Left composer controls */}
            <div className="flex items-center gap-1.5 min-w-0">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,.csv,.txt,.json,.md"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                aria-label={t('agent.attachFile')}
                title={t('agent.attachFile')}
                className="w-8 h-8 rounded-full flex items-center justify-center text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition shrink-0"
              >
                <Paperclip size={15} />
              </button>

              <button
                type="button"
                onClick={() => setActiveModal('pool')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-stone-100/90 dark:bg-stone-800 hover:bg-stone-200/80 dark:hover:bg-stone-700 border border-stone-200/70 dark:border-stone-700 text-[11px] font-semibold text-stone-700 dark:text-stone-200 transition truncate"
              >
                <Globe size={12} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="truncate">{activeEngineLabel}</span>
                <ChevronDown size={11} className="text-stone-400 shrink-0" />
              </button>

              {!compact && (
                <button
                  type="button"
                  onClick={() => setActiveModal('skills')}
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-stone-50 dark:bg-stone-800/60 hover:bg-stone-100 dark:hover:bg-stone-700 border border-stone-200/60 dark:border-stone-700/60 text-[11px] font-medium text-stone-600 dark:text-stone-300 transition shrink-0"
                >
                  <Compass size={12} className="text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>{t('agent.skillsPill')}</span>
                </button>
              )}
            </div>

            {/* Right voice + send controls */}
            <div className="flex items-center gap-1.5 shrink-0">
              {ttsSupported && (
                <button
                  type="button"
                  onClick={() => {
                    if (speakingMsgId) {
                      stopSpeaking();
                    } else {
                      setVoiceReplyEnabled((v) => !v);
                    }
                  }}
                  aria-label={voiceReplyEnabled ? t('agent.voiceReplyOn') : t('agent.voiceReplyOff')}
                  title={voiceReplyEnabled ? t('agent.voiceReplyOn') : t('agent.voiceReplyOff')}
                  className={`w-8 h-8 rounded-full flex items-center justify-center transition ${
                    speakingMsgId
                      ? 'bg-emerald-600 text-white'
                      : voiceReplyEnabled
                        ? 'bg-stone-100 dark:bg-stone-800 text-emerald-700 dark:text-emerald-400 hover:bg-stone-200 dark:hover:bg-stone-700'
                        : 'bg-stone-100 dark:bg-stone-800 text-stone-400 hover:bg-stone-200 dark:hover:bg-stone-700'
                  }`}
                >
                  {voiceReplyEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
                </button>
              )}
              {speechSupported && (
                <button
                  type="button"
                  onClick={toggleVoice}
                  aria-label={listening ? t('agent.voiceStop') : t('agent.voiceStart')}
                  title={listening ? t('agent.voiceListening') : t('agent.voiceStart')}
                  className={`w-8 h-8 rounded-full flex items-center justify-center transition ${
                    listening
                      ? 'bg-rose-600 text-white animate-pulse'
                      : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
                  }`}
                >
                  {listening ? <MicOff size={14} /> : <Mic size={14} />}
                </button>
              )}
              {loading ? (
                <button
                  type="button"
                  onClick={() => stopGeneration(activeThreadId)}
                  aria-label={t('agent.stopGenerating')}
                  title={t('agent.stopGenerating')}
                  className="inline-flex items-center gap-1 h-8 px-3 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold transition shadow-sm"
                >
                  <Square size={11} />
                  <span>{t('agent.stopGenerating')}</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim() && !attachment}
                  aria-label={t('agent.send')}
                  className="w-8 h-8 rounded-full flex items-center justify-center bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 hover:bg-black dark:hover:bg-white disabled:opacity-30 transition shadow-sm"
                >
                  <ArrowUp size={15} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </form>
  );

  return (
    <div className="relative flex h-full min-h-0 w-full bg-white dark:bg-stone-950 overflow-hidden">
      {/* LEFT SIDEBAR RAIL — Multi-Chat History + Calm Utility Navigation */}
      {sidebarOpen && (
        <>
          {/* Mobile backdrop when sidebar overlays */}
          <div
            onClick={() => setSidebarOpen(false)}
            className={`${compact ? 'absolute' : 'fixed md:hidden'} inset-0 z-20 bg-black/25 backdrop-blur-sm`}
            aria-hidden="true"
          />
          <aside
            className={`${
              compact
                ? 'absolute inset-y-0 left-0 z-30 w-64 shadow-xl'
                : 'fixed md:static inset-y-0 left-0 z-30 w-64 shrink-0 shadow-xl md:shadow-none'
            } flex flex-col bg-stone-50/95 dark:bg-stone-900/95 border-r border-stone-200/70 dark:border-stone-800`}
          >
            {/* Search chats */}
            <div className="p-3 border-b border-stone-200/60 dark:border-stone-800/70">
              <div className="relative flex items-center">
                <Search size={13} className="absolute left-3 text-stone-400 pointer-events-none" />
                <input
                  type="text"
                  value={chatSearch}
                  onChange={(e) => setChatSearch(e.target.value)}
                  placeholder={t('agent.searchChats')}
                  aria-label={t('agent.searchChats')}
                  className="w-full rounded-xl bg-white dark:bg-stone-950 border border-stone-200/80 dark:border-stone-800 pl-8 pr-3 py-1.5 text-xs text-ink-900 dark:text-ink-50 placeholder:text-stone-400 outline-none focus:border-stone-400 transition"
                />
              </div>
            </div>

            {/* Chronological chat list */}
            <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4">
              {groupedThreads.length === 0 ? (
                <div className="px-2 py-8 text-center space-y-1.5">
                  <MessageSquare size={18} className="mx-auto text-stone-300 dark:text-stone-600" />
                  <p className="text-[11px] text-stone-400 leading-relaxed">{t('agent.noChatsYet')}</p>
                </div>
              ) : (
                groupedThreads.map((group) => (
                  <div key={group.key} className="space-y-0.5">
                    <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-stone-400 dark:text-stone-500">
                      {t(group.key)}
                    </div>
                    {group.items.map((th) => {
                      const isActive = th.id === activeThreadId;
                      const isRunning = Boolean(activeStreams[th.id]);
                      return (
                        <div
                          key={th.id}
                          onClick={() => void selectThread(th)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              void selectThread(th);
                            }
                          }}
                          className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs cursor-pointer transition ${
                            isActive
                              ? 'bg-white dark:bg-stone-800 text-ink-900 dark:text-ink-50 font-semibold shadow-sm border border-stone-200/70 dark:border-stone-700'
                              : 'text-stone-600 dark:text-stone-300 hover:bg-stone-200/50 dark:hover:bg-stone-800/60'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isRunning && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />}
                            <span className="truncate">{th.title || t('agent.untitledChat')}</span>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => deleteThread(th.id, e)}
                            aria-label={t('agent.deleteChat')}
                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 text-stone-400 hover:text-rose-600 transition shrink-0"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            {/* Clean Left-Rail Utility Links */}
            <div className="px-2.5 py-2.5 border-t border-stone-200/60 dark:border-stone-800/70 space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setActiveModal('skills');
                  if (compact || (typeof window !== 'undefined' && window.innerWidth < 768)) setSidebarOpen(false);
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs font-medium text-stone-700 dark:text-stone-300 hover:bg-stone-200/60 dark:hover:bg-stone-800 transition"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Compass size={14} className="text-stone-500" />
                  <span>{t('agent.navExplore')}</span>
                </span>
                <span className="text-[10px] font-semibold text-stone-400 tabular-nums">65</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveModal('memories');
                  if (compact || (typeof window !== 'undefined' && window.innerWidth < 768)) setSidebarOpen(false);
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs font-medium text-stone-700 dark:text-stone-300 hover:bg-stone-200/60 dark:hover:bg-stone-800 transition"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Brain size={14} className="text-stone-500" />
                  <span>{t('agent.navMemory')}</span>
                </span>
                {memories.length > 0 && (
                  <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {memories.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveModal('pool');
                  if (compact || (typeof window !== 'undefined' && window.innerWidth < 768)) setSidebarOpen(false);
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs font-medium text-stone-700 dark:text-stone-300 hover:bg-stone-200/60 dark:hover:bg-stone-800 transition"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Zap size={14} className="text-amber-500" />
                  <span>{t('agent.navPool')}</span>
                </span>
                <span
                  className={`w-2 h-2 rounded-full ${hasCloudKeys ? 'bg-emerald-500' : 'bg-amber-400'}`}
                />
              </button>
              {onOpenBriefing && (
                <button
                  type="button"
                  onClick={onOpenBriefing}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium text-stone-700 dark:text-stone-300 hover:bg-stone-200/60 dark:hover:bg-stone-800 transition"
                >
                  <Sparkles size={14} className="text-emerald-600 dark:text-emerald-400" />
                  <span>{t('agent.navBriefing')}</span>
                </button>
              )}
            </div>

            {/* Pinned bottom "+ New Chat" primary pill */}
            <div className="p-3 pt-1">
              <button
                type="button"
                onClick={startNewChat}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 hover:bg-black dark:hover:bg-white text-xs font-bold shadow-sm transition active:scale-95"
              >
                <Plus size={14} />
                <span>{t('agent.newChat')}</span>
              </button>
            </div>
          </aside>
        </>
      )}

      {/* MAIN SERENE CANVAS */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Whisper-Clean Top Bar */}
        <header className="flex items-center justify-between gap-2 px-3 sm:px-5 py-2.5 border-b border-stone-100 dark:border-stone-800/70 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label={t('agent.toggleSidebar')}
              title={t('agent.toggleSidebar')}
              className="w-8 h-8 rounded-xl flex items-center justify-center text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition shrink-0"
            >
              <PanelLeft size={16} />
            </button>
            <div className="flex items-center gap-2 min-w-0">
              <span className="magida-orb-sm w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="text-xs font-semibold text-ink-900 dark:text-ink-50 truncate">
                {activeThread?.title || store?.name || t('agent.title')}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={startNewChat}
                aria-label={t('agent.newChat')}
                title={t('agent.newChat')}
                className="w-8 h-8 rounded-xl flex items-center justify-center text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition"
              >
                <Plus size={15} />
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveModal('skills')}
              aria-label={t('agent.navExplore')}
              title={t('agent.navExplore')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-semibold text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition"
            >
              <Compass size={13} className="text-emerald-600 dark:text-emerald-400" />
              <span className="hidden sm:inline">{t('agent.navExplore')}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveModal('pool')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-stone-100/80 dark:bg-stone-800/80 hover:bg-stone-200/70 dark:hover:bg-stone-700 text-[11px] font-semibold text-stone-700 dark:text-stone-200 transition"
            >
              <span className={`w-1.5 h-1.5 rounded-full ${hasCloudKeys ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              <span>{t('agent.poolTitle')}</span>
            </button>
          </div>
        </header>

        {/* BODY: Either Centered Serene Orb Hero OR Active Conversation Stream */}
        {isHeroEmpty ? (
          <div className="flex-1 overflow-y-auto flex flex-col items-center px-4 sm:px-8 py-8">
            {/* my-auto, not justify-center: centred when it fits, and when it
                does not (a short screen) it starts at the top instead of
                pushing the orb and greeting out of reach above the toolbar. */}
            <div className={`w-full ${compact ? 'max-w-md' : 'max-w-2xl'} mx-auto my-auto flex flex-col items-center space-y-6`}>
              {/* Sculptural Luminous MAGIDA Orb */}
              <div
                className={`magida-orb ${compact ? 'w-16 h-16' : 'w-20 h-20 sm:w-24 sm:h-24'}`}
                aria-hidden="true"
              />

              {/* Personalized Two-Line Editorial Greeting */}
              <div className="text-center space-y-1">
                <h2
                  className={`font-display font-bold tracking-tight text-ink-900 dark:text-ink-50 ${
                    compact ? 'text-xl' : 'text-2xl sm:text-3xl'
                  }`}
                >
                  {t(greetKey, { name: firstName })}
                </h2>
                <p
                  className={`font-display font-bold tracking-tight text-ink-900 dark:text-ink-50 ${
                    compact ? 'text-lg' : 'text-2xl sm:text-3xl'
                  }`}
                >
                  {t('agent.heroLinePrefix')}{' '}
                  <span className="bg-gradient-to-r from-emerald-600 via-teal-500 to-amber-500 bg-clip-text text-transparent">
                    {t('agent.heroLineAccent')}
                  </span>
                </p>
              </div>

              {/* Centered Elevated Command Deck Composer */}
              <div className="w-full pt-1">{renderCommandDeck(true)}</div>

              {/* 5 Crisp Executive Autonomous Action Pills */}
              <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">
                {HERO_PILLS.map(({ icon: Icon, labelKey, promptKey }) => (
                  <button
                    key={labelKey}
                    type="button"
                    onClick={() => void sendMessage(t(promptKey))}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white dark:bg-stone-900 border border-stone-200/90 dark:border-stone-700/80 text-xs font-medium text-stone-700 dark:text-stone-200 hover:border-stone-400 dark:hover:border-stone-500 hover:bg-stone-50 dark:hover:bg-stone-800 shadow-sm transition active:scale-95"
                  >
                    <Icon size={13} className="text-stone-500 dark:text-stone-400 shrink-0" />
                    <span>{t(labelKey)}</span>
                  </button>
                ))}
              </div>

              {/* Proactive Business Brain Alert Feed (one-tap autonomous delegation) */}
              {proactiveAlerts.length > 0 && (
                <div className="w-full rounded-2xl bg-stone-50/90 dark:bg-stone-900/70 border border-stone-200/80 dark:border-stone-800 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-stone-600 dark:text-stone-300">
                      <Brain size={12} className="text-emerald-600 dark:text-emerald-400" />
                      <span>{t('agent.proactiveTitle')}</span>
                      <span className="px-1.5 py-0.5 rounded-full bg-stone-200/80 dark:bg-stone-800 text-[10px] font-bold tabular-nums">
                        {proactiveAlerts.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadProactiveAlerts(true)}
                      disabled={proactiveLoading}
                      aria-label={t('agent.proactiveRefresh')}
                      className="text-stone-400 hover:text-stone-800 dark:hover:text-stone-100 transition p-2 -m-1"
                    >
                      <RefreshCw size={12} className={proactiveLoading ? 'animate-spin' : ''} />
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {proactiveAlerts.slice(0, compact ? 2 : 3).map((alert) => (
                      <div
                        key={alert.id}
                        className="flex items-center justify-between gap-2.5 rounded-xl bg-white dark:bg-stone-950/90 border border-stone-200/70 dark:border-stone-800 px-3 py-2"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${
                              alert.severity === 'critical'
                                ? 'bg-rose-500'
                                : alert.severity === 'high'
                                  ? 'bg-amber-500'
                                  : 'bg-emerald-500'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-semibold text-ink-900 dark:text-ink-50 truncate">
                                {alert.title}
                              </span>
                              {alert.financial_impact && (
                                <span className="text-[10px] font-mono font-semibold text-stone-500 dark:text-stone-400">
                                  {alert.financial_impact}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-stone-500 dark:text-stone-400 truncate">
                              {alert.what_detected}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void sendMessage(alert.executable_prompt)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-[11px] font-semibold hover:bg-black dark:hover:bg-white transition shrink-0"
                        >
                          <span>{t('agent.proactiveRun')}</span>
                          <ArrowRight size={10} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
              <div className="max-w-3xl mx-auto space-y-6">
                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    data-message-role={msg.role}
                    data-message-status={msg.status || 'completed'}
                    className={`flex flex-col gap-2.5 ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                  >
                    {msg.role === 'user' ? (
                      <div className="max-w-[85%] rounded-3xl rounded-br-lg px-4 py-2.5 bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-sm leading-relaxed whitespace-pre-wrap break-words shadow-sm">
                        {msg.attachment_name && (
                          <div className="inline-flex items-center gap-1 mb-1 px-2 py-0.5 rounded-full bg-white/15 dark:bg-black/15 text-[10px] font-mono">
                            <Paperclip size={10} />
                            <span className="truncate max-w-[180px]">{msg.attachment_name}</span>
                          </div>
                        )}
                        <div>{msg.content}</div>
                      </div>
                    ) : (
                      <div className="w-full flex items-start gap-3">
                        <div
                          className={`magida-orb-sm w-6 h-6 shrink-0 mt-0.5 ${msg.status === 'streaming' ? 'magida-orb-thinking' : ''}`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1 space-y-3">
                          {msg.status && msg.status !== 'completed' && msg.status !== 'streaming' && (
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  msg.status === 'error'
                                    ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                                    : msg.status === 'partial'
                                      ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                                      : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 border border-stone-200 dark:border-stone-700'
                                }`}
                              >
                                <AlertTriangle size={10} />
                                {msg.status === 'error'
                                  ? t('agent.statusError')
                                  : msg.status === 'partial'
                                    ? t('agent.statusPartial')
                                    : t('agent.statusCancelled')}
                              </span>
                              {msg.retry_prompt && !loading && (
                                <button
                                  type="button"
                                  onClick={() => void sendMessage(msg.retry_prompt!, { retryOf: msg })}
                                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 hover:bg-black dark:hover:bg-white transition"
                                >
                                  <RotateCcw size={10} />
                                  <span>{t('agent.retryMessage')}</span>
                                </button>
                              )}
                            </div>
                          )}

                          {msg.credential_notice?.message && (
                            <div
                              role="note"
                              className="flex items-start gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-medium bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-200 border border-sky-200/80 dark:border-sky-800/60"
                            >
                              <KeyRound size={12} className="shrink-0 mt-0.5" />
                              <span>{msg.credential_notice.message}</span>
                            </div>
                          )}

                          {msg.replayed && msg.status && msg.status !== 'completed' && (
                            <div
                              role="note"
                              className="flex items-start gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-medium bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-200 border border-stone-200 dark:border-stone-700"
                            >
                              <ShieldCheck size={12} className="shrink-0 mt-0.5" />
                              <span>{t('agent.retryNotRerun')}</span>
                            </div>
                          )}

                          {msg.content ? (
                            <MarkdownText
                              text={msg.content}
                              className="text-sm leading-relaxed text-ink-900 dark:text-ink-50"
                              onInternalLink={(path) => {
                                navigate(path);
                                onNavigate?.();
                              }}
                            />
                          ) : msg.status === 'streaming' ? (
                            <div className="text-xs font-medium text-stone-500">
                              {activeStream?.phase === 'tool' && activeStream.activeTool
                                ? t('agent.phaseRunningTool', { tool: t(toolActivityKey(activeStream.activeTool)) })
                                : activeStream?.phase === 'streaming'
                                  ? t('agent.phaseStreaming')
                                  : t('agent.phaseThinking')}
                            </div>
                          ) : null}

                          {/* Inline Visual Analytics Blocks */}
                          {msg.visuals && msg.visuals.length > 0 && (
                            <div className="space-y-2.5">
                              {msg.visuals.map((v, vi) => (
                                <VisualBlock key={vi} visual={v} />
                              ))}
                            </div>
                          )}

                          {/* Confirmation Card */}
                          {msg.pending_confirmation && (
                            <div className="rounded-2xl p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 space-y-2.5">
                              <div className="flex items-start gap-2 text-xs font-bold text-amber-900 dark:text-amber-200">
                                <ShieldAlert size={15} className="shrink-0 mt-0.5" />
                                <div>
                                  <div className="text-[10px] uppercase tracking-wider opacity-75">
                                    {t('agent.confirmNeeded')}
                                  </div>
                                  <div>{msg.pending_confirmation.summary}</div>
                                </div>
                              </div>
                              <ConfirmationPreview preview={msg.pending_confirmation.preview} />
                              {msg.pending_confirmation.resolved === 'approved' ? (
                                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                                  <CheckCircle2 size={14} /> {t('agent.approved')}
                                </div>
                              ) : msg.pending_confirmation.resolved === 'cancelled' ? (
                                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-500">
                                  <XCircle size={14} /> {t('agent.cancelled')}
                                </div>
                              ) : (
                                <div className="flex gap-2">
                                  <button
                                    type="button"
                                    disabled={confirmBusyId === msg.id}
                                    onClick={() => handleConfirm(msg.id, msg.pending_confirmation!)}
                                    className="pill-action text-xs !py-1.5 !px-3.5"
                                  >
                                    {confirmBusyId === msg.id && <Loader2 size={12} className="animate-spin" />}
                                    <span>{t('agent.approve')}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={confirmBusyId === msg.id}
                                    onClick={() => handleCancelConfirm(msg.id)}
                                    className="btn-secondary text-xs !py-1.5 !px-3.5 rounded-full"
                                  >
                                    {t('agent.cancel')}
                                  </button>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Generated Document Artifacts */}
                          {msg.artifacts?.map((art, i) => (
                            <div
                              key={i}
                              className="rounded-2xl bg-stone-50 dark:bg-stone-900 border border-stone-200/80 dark:border-stone-800 p-3.5 flex flex-col gap-2.5"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
                                  <FileText size={16} />
                                </div>
                                <div className="min-w-0">
                                  <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">
                                    {art.title}
                                  </div>
                                  <div className="text-[10px] font-mono text-stone-500 truncate">{art.filename}</div>
                                </div>
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => downloadArtifact(art)}
                                  className="pill-action text-[11px] !py-1.5 !px-3"
                                >
                                  <Download size={12} />
                                  <span>{t('agent.download')}</span>
                                </button>
                                {art.format === 'html' && (
                                  <button
                                    type="button"
                                    onClick={() => printHtmlArtifact(art)}
                                    className="btn-secondary text-[11px] !py-1.5 !px-3 rounded-full"
                                  >
                                    <Printer size={12} />
                                    <span>{t('agent.printPdf')}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard
                                      ?.writeText(art.content)
                                      .then(() => toast.success(t('agent.copied')))
                                      .catch(() => {});
                                  }}
                                  className="btn-secondary text-[11px] !py-1.5 !px-3 rounded-full"
                                >
                                  <Copy size={12} />
                                  <span>{t('agent.copy')}</span>
                                </button>
                              </div>
                            </div>
                          ))}

                          {/* Web Research Citations */}
                          {msg.citations && msg.citations.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                                {t('agent.sources')}
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {msg.citations.slice(0, 6).map((c, i) => (
                                  <a
                                    key={i}
                                    href={c.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-[11px] font-medium text-stone-700 dark:text-stone-300 hover:border-stone-400 max-w-full"
                                  >
                                    <ExternalLink size={10} className="shrink-0" />
                                    <span className="truncate max-w-[200px]">{c.title}</span>
                                  </a>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* App Navigation & External WhatsApp Actions */}
                          {msg.actions && msg.actions.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {msg.actions.map((a, i) =>
                                a.kind === 'link' ? (
                                  <a
                                    key={i}
                                    href={a.to}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold transition"
                                  >
                                    <span>{a.label}</span>
                                    <ExternalLink size={11} />
                                  </a>
                                ) : (
                                  <button
                                    key={i}
                                    type="button"
                                    onClick={() => {
                                      navigate(a.to);
                                      onNavigate?.();
                                    }}
                                    className="btn-secondary text-[11px] !py-1.5 !px-3 rounded-full"
                                  >
                                    <span>{t('agent.openScreen', { label: a.label })}</span>
                                    <ArrowRight size={11} />
                                  </button>
                                )
                              )}
                            </div>
                          )}

                          {/* Spoken playback, the steps taken, and (on request) the answer's technical details */}
                          {msg.provider && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <button
                                type="button"
                                onClick={() => toggleDetails(msg.id)}
                                aria-expanded={detailsShown.has(msg.id)}
                                aria-label={t('agent.answerDetails')}
                                title={t('agent.answerDetails')}
                                data-answer-details-toggle
                                className={`inline-flex items-center justify-center p-2 -m-1.5 rounded-full transition ${
                                  detailsShown.has(msg.id)
                                    ? 'text-emerald-700 dark:text-emerald-300'
                                    : 'text-stone-400 hover:text-stone-600 dark:text-stone-500 dark:hover:text-stone-300'
                                }`}
                              >
                                <Info size={12} />
                              </button>
                              {detailsShown.has(msg.id) && (
                                <span
                                  data-answer-details
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/60 dark:border-emerald-800/60"
                                >
                                  <Zap size={9} className="text-amber-500" />
                                  {msg.provider}
                                </span>
                              )}
                              {detailsShown.has(msg.id) && msg.metrics && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300">
                                  <Cpu size={9} className="text-emerald-600 dark:text-emerald-400" />
                                  {msg.metrics.deterministic
                                    ? t('agent.metricsZeroToken')
                                    : t('agent.metricsTokens', { tokens: (msg.metrics.total_tokens || 0).toLocaleString() })}
                                  {msg.metrics.estimated_tokens_saved && msg.metrics.estimated_tokens_saved > 0
                                    ? ` · ${t('agent.metricsSaved', { saved: msg.metrics.estimated_tokens_saved.toLocaleString() })}`
                                    : ''}
                                  {msg.metrics.latency_ms ? ` · ${msg.metrics.latency_ms}ms` : ''}
                                </span>
                              )}
                              {detailsShown.has(msg.id) && msg.metrics && (msg.metrics.parallel_batches || 0) > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300">
                                  <Layers size={9} />
                                  {t('agent.metricsParallel', { count: msg.metrics.parallel_batches || 0 })}
                                </span>
                              )}
                              {detailsShown.has(msg.id) && msg.metrics && (msg.metrics.cache_hits || 0) > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300">
                                  {t('agent.metricsCache', { count: msg.metrics.cache_hits || 0 })}
                                </span>
                              )}
                              {ttsSupported && (msg.spoken_reply || msg.content) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    speakingMsgId === msg.id
                                      ? stopSpeaking()
                                      : speakText(msg.spoken_reply || msg.content, msg.id)
                                  }
                                  aria-label={speakingMsgId === msg.id ? t('agent.voiceStopSpeaking') : t('agent.voiceSpeak')}
                                  title={speakingMsgId === msg.id ? t('agent.voiceStopSpeaking') : t('agent.voiceSpeak')}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700 transition"
                                >
                                  {speakingMsgId === msg.id ? <VolumeX size={9} /> : <Volume2 size={9} />}
                                </button>
                              )}
                              {groupAgentSteps(msg.executed_tools).map((tl, idx) => (
                                <span
                                  key={idx}
                                  title={detailsShown.has(msg.id) ? tl.tools.join(', ') : undefined}
                                  data-agent-step={tl.activity}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium ${
                                    tl.status === 'error'
                                      ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                                      : tl.status === 'running'
                                        ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                                        : 'bg-stone-100 dark:bg-stone-800 text-stone-500 dark:text-stone-300'
                                  }`}
                                >
                                  {tl.status === 'running' ? (
                                    <Loader2 size={9} className="animate-spin" />
                                  ) : tl.status === 'error' ? (
                                    <XCircle size={9} />
                                  ) : (
                                    <Wrench size={9} />
                                  )}
                                  {t(toolActivityKey(tl.tools[0]))}
                                  {tl.count > 1 && <span className="opacity-60">×{tl.count}</span>}
                                </span>
                              ))}
                            </div>
                          )}

                          {/* Live tool pills while still streaming (before provider label arrives) */}
                          {!msg.provider && msg.executed_tools && msg.executed_tools.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              {groupAgentSteps(msg.executed_tools).map((tl, idx) => (
                                <span
                                  key={idx}
                                  data-agent-step={tl.activity}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium ${
                                    tl.status === 'error'
                                      ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                                      : tl.status === 'running'
                                        ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                                        : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                  }`}
                                >
                                  {tl.status === 'running' ? (
                                    <Loader2 size={9} className="animate-spin" />
                                  ) : tl.status === 'error' ? (
                                    <XCircle size={9} />
                                  ) : (
                                    <Check size={9} />
                                  )}
                                  {t(toolActivityKey(tl.tools[0]))}
                                  {tl.count > 1 && <span className="opacity-60">×{tl.count}</span>}
                                </span>
                              ))}
                            </div>
                          )}

                          {/* Follow-up Suggestions */}
                          {msg.suggestions && msg.suggestions.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {msg.suggestions.map((s, i) => (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() => void sendMessage(s)}
                                  className="px-3 py-1.5 rounded-full bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-700 text-[11px] font-medium text-stone-600 dark:text-stone-300 hover:border-stone-400 hover:text-stone-900 dark:hover:text-stone-100 transition"
                                >
                                  {s}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ))}

                {loading && messages[messages.length - 1]?.status !== 'streaming' && (
                  <div className="flex items-center gap-3">
                    <div className="magida-orb-sm magida-orb-thinking w-6 h-6 shrink-0" aria-hidden="true" />
                    <span className="text-xs font-medium text-stone-500">
                      {activeStream?.phase === 'tool' && activeStream.activeTool
                        ? t('agent.phaseRunningTool', { tool: t(toolActivityKey(activeStream.activeTool)) })
                        : activeStream?.phase === 'streaming'
                          ? t('agent.phaseStreaming')
                          : t('agent.thinking')}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Pinned Bottom Command Deck */}
            <div className="shrink-0 px-3 sm:px-6 pb-3 sm:pb-4 pt-2 bg-white/95 dark:bg-stone-950/95">
              <div className="max-w-3xl mx-auto">{renderCommandDeck(false)}</div>
            </div>
          </>
        )}
      </div>

      {/* CLEAN MODAL OVERLAYS (Skills Studio / Store Memory / AI Engine & Keys) */}
      {activeModal !== 'none' && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setActiveModal('none');
          }}
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white dark:bg-stone-900 w-full max-w-xl max-h-[84dvh] rounded-3xl border border-stone-200/80 dark:border-stone-800 shadow-2xl flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between gap-2 px-5 py-4 border-b border-stone-200/70 dark:border-stone-800 shrink-0">
              <div className="flex items-center gap-2 font-display font-bold text-sm text-ink-900 dark:text-ink-50">
                {activeModal === 'skills' && (
                  <>
                    <Compass size={16} className="text-emerald-600" />
                    <span>{t('agent.skillsTitle')}</span>
                  </>
                )}
                {activeModal === 'memories' && (
                  <>
                    <Brain size={16} className="text-emerald-600" />
                    <span>{t('agent.memoriesTitle')}</span>
                  </>
                )}
                {activeModal === 'pool' && (
                  <>
                    <Zap size={16} className="text-amber-500" />
                    <span>{t('agent.poolTitle')}</span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => setActiveModal('none')}
                aria-label={t('common.close')}
                className="w-8 h-8 rounded-full flex items-center justify-center text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition"
              >
                <X size={16} />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto space-y-4">
              {activeModal === 'skills' && (
                <>
                  <div className="relative flex items-center">
                    <Search size={14} className="absolute left-3.5 text-stone-400 pointer-events-none" />
                    <input
                      type="text"
                      value={skillQuery}
                      onChange={(e) => setSkillQuery(e.target.value)}
                      placeholder={t('agent.skillsSearch')}
                      className="input !pl-9 !py-2 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {filteredSkills.map((skill) => {
                      const promptKey = SKILL_PROMPTS[skill.id] || 'agent.qOverview';
                      return (
                        <button
                          key={skill.id}
                          type="button"
                          onClick={() => {
                            setActiveModal('none');
                            void sendMessage(t(promptKey));
                          }}
                          className="text-left rounded-2xl p-3.5 bg-stone-50/90 dark:bg-stone-800/60 border border-stone-200/70 dark:border-stone-700/70 hover:border-emerald-500/60 hover:bg-white dark:hover:bg-stone-800 transition space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-ink-900 dark:text-ink-50">{skill.name}</span>
                            <span className="badge badge-neutral text-[9px] py-0 shrink-0">{skill.category}</span>
                          </div>
                          <p className="text-[11px] text-stone-500 dark:text-stone-400 leading-relaxed">
                            {skill.description}
                          </p>
                          <div className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                            <span>{t('agent.skillTry')}</span>
                            <ArrowRight size={10} />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              {activeModal === 'memories' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold tabular-nums text-stone-500">
                      {t('agent.memoriesTitle')} ({memories.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => void loadMemories()}
                      className="inline-flex items-center gap-1 text-xs text-stone-500 hover:text-stone-900 dark:hover:text-stone-100"
                    >
                      <RefreshCw size={12} />
                      <span>{t('agent.poolRefresh')}</span>
                    </button>
                  </div>
                  {memories.length === 0 ? (
                    <div className="inset-well py-8 text-center text-xs text-stone-500 leading-relaxed">
                      {t('agent.memoriesEmpty')}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {memories.map((m) => (
                        <div
                          key={m.memory_key}
                          className="flex items-start justify-between gap-3 p-3 rounded-2xl bg-stone-50 dark:bg-stone-800/70 border border-stone-200/70 dark:border-stone-700/70"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-[11px] font-bold text-emerald-700 dark:text-emerald-400 truncate">
                              {m.memory_key}
                            </div>
                            <div className="text-xs text-stone-700 dark:text-stone-200 mt-0.5 break-words">
                              {m.memory_value}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteMemory(m.memory_key)}
                            aria-label={t('agent.memoryDeleted')}
                            className="p-1 text-stone-400 hover:text-rose-600 transition shrink-0"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {activeModal === 'pool' && (
                <div className="space-y-4 text-xs">
                  {/* Credential Routing Mode Switcher (Auto / Magida Managed / BYOK) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-ink-900 dark:text-ink-50">{t('agent.providerSectionTitle')}</span>
                      <button
                        type="button"
                        onClick={() => {
                          void loadProviders();
                          void loadPoolStatus();
                        }}
                        className="inline-flex items-center gap-1 text-stone-500 hover:text-stone-900 dark:hover:text-stone-100"
                      >
                        <RefreshCw size={12} />
                        <span>{t('agent.poolRefresh')}</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-stone-100 dark:bg-stone-800">
                      {(
                        [
                          { id: 'auto', label: t('agent.modeAuto') },
                          { id: 'platform', label: t('agent.modePlatform') },
                          { id: 'byok', label: t('agent.modeByok') },
                        ] as const
                      ).map((m) => {
                        const active = (providerOverview?.preferences?.credential_mode || 'auto') === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            disabled={savingPrefs}
                            onClick={() => void handleUpdatePreferences({ credential_mode: m.id })}
                            className={`py-2 px-2 rounded-xl text-[11px] font-bold transition ${
                              active
                                ? 'bg-white dark:bg-stone-900 text-ink-900 dark:text-ink-50 shadow-sm'
                                : 'text-stone-500 hover:text-ink-900 dark:hover:text-ink-50'
                            }`}
                          >
                            {m.label}
                          </button>
                        );
                      })}
                    </div>

                    <p className="text-[11px] text-stone-500 dark:text-stone-400">
                      {(providerOverview?.preferences?.credential_mode || 'auto') === 'byok'
                        ? t('agent.modeByokDesc')
                        : (providerOverview?.preferences?.credential_mode || 'auto') === 'platform'
                          ? t('agent.modePlatformDesc')
                          : t('agent.modeAutoDesc')}
                    </p>

                    <label className="flex items-center gap-2 text-[11px] text-stone-600 dark:text-stone-300 cursor-pointer pt-0.5">
                      <input
                        type="checkbox"
                        checked={providerOverview?.preferences?.fallback_enabled !== false}
                        disabled={savingPrefs}
                        onChange={(e) => void handleUpdatePreferences({ fallback_enabled: e.target.checked })}
                        className="rounded border-stone-300"
                      />
                      <span>{t('agent.fallbackToggleLabel')}</span>
                    </label>
                  </div>

                  {/* Provider Grid (OpenAI, Gemini, Anthropic Claude, Groq, OpenRouter, Cerebras, Mistral, GitHub) */}
                  {providerOverview && (
                    <div className="space-y-3">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {providerOverview.providers.map((prov) => {
                          const isSelected = selectedConfigProvider === prov.id;
                          const isPreferred = providerOverview.preferences.preferred_provider === prov.id;
                          return (
                            <button
                              key={prov.id}
                              type="button"
                              onClick={() => {
                                setSelectedConfigProvider(prov.id);
                                setByokKeyInput('');
                                setValidationFeedback(null);
                              }}
                              className={`text-left px-2.5 py-2 rounded-2xl border transition ${
                                isSelected
                                  ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 border-stone-900 dark:border-stone-100 shadow-sm'
                                  : 'bg-stone-50 dark:bg-stone-800/80 border-stone-200/80 dark:border-stone-700/80 text-ink-900 dark:text-ink-50 hover:border-stone-400'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-bold text-[11px] truncate">{prov.name}</span>
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    prov.byok_configured || prov.platform_available
                                      ? 'bg-emerald-500'
                                      : 'bg-stone-300 dark:bg-stone-600'
                                  }`}
                                />
                              </div>
                              <div className={`text-[10px] mt-0.5 truncate ${isSelected ? 'opacity-80' : 'text-stone-500'}`}>
                                {prov.byok_configured
                                  ? t('agent.byokConnected')
                                  : prov.platform_available
                                    ? t('agent.platformReady')
                                    : t('agent.platformUnavailable')}
                              </div>
                              {isPreferred && (
                                <div className="text-[9px] font-bold uppercase tracking-wider mt-1 text-emerald-500">
                                  {t('agent.providerActive')}
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {/* Selected Provider Detail + Model Picker + Encrypted BYOK Key Controls */}
                      {(() => {
                        const prov = providerOverview.providers.find((p) => p.id === selectedConfigProvider);
                        if (!prov) return null;
                        const activeModelId =
                          providerOverview.preferences.preferred_provider === prov.id
                            ? providerOverview.preferences.preferred_model || ''
                            : '';
                        const existingCred = byokScope === 'store' ? prov.store_byok : prov.user_byok;

                        return (
                          <div className="rounded-2xl p-3.5 bg-stone-50/90 dark:bg-stone-800/60 border border-stone-200/80 dark:border-stone-700/80 space-y-3">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div>
                                <div className="font-bold text-sm text-ink-900 dark:text-ink-50">{prov.name}</div>
                                <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                  {prov.supports_streaming && (
                                    <span className="px-1.5 py-0.5 rounded-full bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-[9px] font-semibold text-stone-600 dark:text-stone-300">
                                      {t('agent.capStreaming')}
                                    </span>
                                  )}
                                  {prov.supports_vision && (
                                    <span className="px-1.5 py-0.5 rounded-full bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-[9px] font-semibold text-stone-600 dark:text-stone-300">
                                      {t('agent.capVision')}
                                    </span>
                                  )}
                                  <span className="px-1.5 py-0.5 rounded-full bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-[9px] font-semibold text-stone-600 dark:text-stone-300">
                                    {t('agent.capTools')}
                                  </span>
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={savingPrefs}
                                onClick={() =>
                                  void handleUpdatePreferences({
                                    preferred_provider: prov.id,
                                    preferred_model: activeModelId || prov.default_model,
                                  })
                                }
                                className="pill-action text-[11px] !py-1.5 !px-3"
                              >
                                <Check size={12} />
                                <span>
                                  {providerOverview.preferences.preferred_provider === prov.id
                                    ? t('agent.providerActiveBtn')
                                    : t('agent.providerUseBtn', { provider: prov.name })}
                                </span>
                              </button>
                            </div>

                            {/* Model selector */}
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-stone-600 dark:text-stone-300 block">
                                {t('agent.modelSelectLabel')}
                              </label>
                              <select
                                value={activeModelId}
                                disabled={savingPrefs}
                                onChange={(e) =>
                                  void handleUpdatePreferences({
                                    preferred_provider: prov.id,
                                    preferred_model: e.target.value || null,
                                  })
                                }
                                className="input !py-2 text-xs"
                              >
                                <option value="">{`${t('agent.modelAutoDefault')} (${prov.default_model})`}</option>
                                {prov.models.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {`${m.name} (${m.id})`}
                                  </option>
                                ))}
                              </select>
                            </div>

                            {/* BYOK Key Form */}
                            <form onSubmit={handleSaveByok} className="pt-2 border-t border-stone-200/70 dark:border-stone-700/70 space-y-2.5">
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="inline-flex items-center gap-1.5 font-bold text-ink-900 dark:text-ink-50">
                                  <KeyRound size={13} className="text-emerald-600" />
                                  <span>{prov.name} API Key (AES-256-GCM)</span>
                                </div>
                                {user?.role === 'admin' && (
                                  <div className="inline-flex rounded-full bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 p-0.5 text-[10px]">
                                    <button
                                      type="button"
                                      onClick={() => setByokScope('user')}
                                      className={`px-2 py-0.5 rounded-full font-semibold transition ${
                                        byokScope === 'user' ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900' : 'text-stone-500'
                                      }`}
                                    >
                                      {t('agent.byokScopePersonal')}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setByokScope('store')}
                                      className={`px-2 py-0.5 rounded-full font-semibold transition ${
                                        byokScope === 'store' ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900' : 'text-stone-500'
                                      }`}
                                    >
                                      {t('agent.byokScopeStore')}
                                    </button>
                                  </div>
                                )}
                              </div>

                              {existingCred && (
                                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-700">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <ShieldCheck
                                      size={14}
                                      className={
                                        existingCred.validation_status === 'valid'
                                          ? 'text-emerald-600 shrink-0'
                                          : 'text-amber-500 shrink-0'
                                      }
                                    />
                                    <span className="font-mono text-[11px] text-ink-900 dark:text-ink-50 truncate">
                                      {existingCred.key_masked}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    disabled={removingByok}
                                    onClick={() => void handleRemoveByok(prov.id, byokScope)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition shrink-0"
                                  >
                                    <Trash2 size={11} />
                                    <span>{t('agent.byokRemoveBtn')}</span>
                                  </button>
                                </div>
                              )}

                              <input
                                type="password"
                                value={byokKeyInput}
                                onChange={(e) => {
                                  setByokKeyInput(e.target.value);
                                  setValidationFeedback(null);
                                }}
                                placeholder={t('agent.byokKeyPlaceholder', { provider: prov.name, hint: prov.key_prefix_hint })}
                                className="input !py-2 text-xs font-mono"
                                autoComplete="off"
                              />

                              {validationFeedback && (
                                <div
                                  className={`px-3 py-2 rounded-xl text-[11px] font-medium flex items-center gap-1.5 ${
                                    validationFeedback.ok
                                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                                      : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                                  }`}
                                >
                                  {validationFeedback.ok ? <CheckCircle2 size={13} className="shrink-0" /> : <AlertTriangle size={13} className="shrink-0" />}
                                  <span>{validationFeedback.text}</span>
                                </div>
                              )}

                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={!byokKeyInput.trim() || validatingKey || savingByok}
                                  onClick={() => void handleValidateByok()}
                                  className="btn-secondary text-xs !py-1.5 !px-3.5 rounded-full"
                                >
                                  {validatingKey && <Loader2 size={12} className="animate-spin" />}
                                  <span>{t('agent.byokValidateBtn')}</span>
                                </button>
                                <button
                                  type="submit"
                                  disabled={!byokKeyInput.trim() || savingByok || validatingKey}
                                  className="pill-action text-xs !py-1.5 !px-4"
                                >
                                  {savingByok && <Loader2 size={12} className="animate-spin" />}
                                  <span>{existingCred ? t('agent.byokReplaceBtn') : t('agent.byokSaveBtn')}</span>
                                </button>
                              </div>
                            </form>
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {!hasCloudKeys && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed">
                      {t('agent.poolNoCloud')}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function VisualBlock({ visual }: { visual: AgentVisual }) {
  if (visual.kind === 'kpi_grid' && Array.isArray(visual.items) && visual.items.length > 0) {
    return (
      <div className="inset-well p-3 space-y-2">
        {visual.title && (
          <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500">{visual.title}</div>
        )}
        <div className="grid grid-cols-2 gap-2">
          {visual.items.map((item, idx) => (
            <div
              key={idx}
              className="px-3 py-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200/60 dark:border-stone-700/60"
            >
              <div className="text-[10px] text-stone-500 truncate">{item.label}</div>
              <div className="text-xs font-bold tabular-nums text-ink-900 dark:text-ink-50 break-words mt-0.5">
                {item.value}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (visual.kind === 'bar_chart' && Array.isArray(visual.data) && visual.data.length > 0) {
    const maxVal = Math.max(1, ...visual.data.map((d) => Math.max(0, Number(d.value) || 0)));
    return (
      <div className="inset-well p-3 space-y-2.5">
        {visual.title && (
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-stone-500">
            <BarChart3 size={11} />
            <span className="truncate">{visual.title}</span>
          </div>
        )}
        <div className="space-y-2">
          {visual.data.slice(0, 10).map((d, idx) => {
            const pct = Math.max(2, Math.round((Math.max(0, Number(d.value) || 0) / maxVal) * 100));
            return (
              <div key={idx} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-ink-900 dark:text-ink-50 truncate">{d.label}</span>
                  <span className="font-bold tabular-nums text-stone-600 dark:text-stone-300 shrink-0">
                    {Number(d.value || 0).toLocaleString()}
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-stone-200/80 dark:bg-stone-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-600 dark:bg-emerald-400"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (visual.kind === 'table' && Array.isArray(visual.columns) && Array.isArray(visual.rows) && visual.rows.length > 0) {
    const normalizedCols = visual.columns.map((c, idx) =>
      typeof c === 'string' ? { key: String(idx), label: c, index: idx } : { key: c.key, label: c.label, index: idx }
    );
    return (
      <div className="inset-well p-3 space-y-2 overflow-hidden">
        {visual.title && (
          <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500">{visual.title}</div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-stone-200/70 dark:border-stone-700/70 text-left text-[10px] text-stone-500 uppercase">
                {normalizedCols.map((c) => (
                  <th key={c.key} className="py-1.5 pr-2 font-semibold">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visual.rows.slice(0, 10).map((row, ri) => (
                <tr key={ri} className="border-b border-stone-200/40 dark:border-stone-800/60 last:border-b-0">
                  {normalizedCols.map((c) => {
                    const raw = Array.isArray(row) ? row[c.index] : row?.[c.key];
                    const val = String(raw ?? '');
                    const isPass = val === 'PASS' || val === 'Healthy' || val === 'Ready';
                    const isWarn = val === 'ACTION NEEDED' || val === 'Reorder Now' || val.startsWith('P1-') || val.startsWith('High');
                    return (
                      <td key={c.key} className="py-1.5 pr-2 text-ink-900 dark:text-ink-50">
                        {isPass ? (
                          <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">{val}</span>
                        ) : isWarn ? (
                          <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">{val}</span>
                        ) : (
                          val
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return null;
}
