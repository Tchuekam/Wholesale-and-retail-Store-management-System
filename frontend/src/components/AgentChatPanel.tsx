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
} from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n, type TranslationKey } from '../lib/i18n';
import { useToast } from './ui/Toast';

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
  spoken_reply?: string;
  attachment_name?: string;
  provider?: string;
  executed_tools?: AgentToolLog[];
  plan?: AgentPlanStep[];
  metrics?: AgentMetrics;
  artifacts?: AgentArtifact[];
  visuals?: AgentVisual[];
  citations?: AgentCitation[];
  actions?: AgentAction[];
  pending_confirmation?: AgentConfirmation | null;
  suggestions?: string[];
  created_at: string;
}

interface ChatThread {
  id: string;
  title: string;
  updated_at: string;
  messages: AgentMessage[];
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

function printHtmlArtifact(artifact: AgentArtifact) {
  const win = window.open('', '_blank', 'width=900,height=700');
  if (!win) {
    downloadArtifact(artifact);
    return;
  }
  win.document.open();
  win.document.write(artifact.content);
  win.document.close();
  win.focus();
  setTimeout(() => {
    try {
      win.print();
    } catch {}
  }, 350);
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
  const threadsKey = `magida_agent_threads_${storeId}`;
  const legacyKey = `magida_agent_history_${storeId}`;

  const [threads, setThreads] = useState<ChatThread[]>(() => loadThreads(threadsKey, legacyKey));
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    () => !compact && (typeof window === 'undefined' || window.innerWidth >= 768)
  );
  const [chatSearch, setChatSearch] = useState('');

  const [input, setInput] = useState('');
  const [attachment, setAttachment] = useState<AgentAttachment | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirmBusyId, setConfirmBusyId] = useState<string | null>(null);

  const [activeModal, setActiveModal] = useState<'none' | 'pool' | 'memories' | 'skills'>('none');
  const [pool, setPool] = useState<PoolSnapshot | null>(null);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [skillQuery, setSkillQuery] = useState('');
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [groqKeyInput, setGroqKeyInput] = useState('');
  const [savingKeys, setSavingKeys] = useState(false);
  const [memories, setMemories] = useState<StoreMemoryItem[]>([]);
  const [proactiveAlerts, setProactiveAlerts] = useState<ProactiveAlert[]>([]);
  const [proactiveLoading, setProactiveLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState(true);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);

  const recognitionRef = useRef<any>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastExternalPromptId = useRef<number>(0);

  const activeThread = useMemo(
    () => (activeThreadId ? threads.find((th) => th.id === activeThreadId) || null : null),
    [threads, activeThreadId]
  );
  const messages = activeThread?.messages || [];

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
      if (!ttsSupported || !text.trim()) return;
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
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

  // Reload threads when user switches store
  useEffect(() => {
    setThreads(loadThreads(threadsKey, legacyKey));
    setActiveThreadId(null);
  }, [threadsKey, legacyKey]);

  // Persist threads slimly to localStorage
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

  // Auto-scroll conversation
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages.length, loading]);

  const loadPoolStatus = useCallback(async () => {
    try {
      const res = await api.get<PoolSnapshot>('/agent/status', { timeout: 6000, noRetry: true });
      setPool(res);
    } catch {}
  }, []);

  const loadMemories = useCallback(async () => {
    try {
      const res = await api.get<{ memories: StoreMemoryItem[] }>('/agent/memories', { timeout: 6000, noRetry: true });
      setMemories(Array.isArray(res?.memories) ? res.memories : []);
    } catch {}
  }, []);

  const loadSkills = useCallback(async () => {
    try {
      const res = await api.get<{ skills: SkillItem[] }>('/agent/skills', { timeout: 6000, noRetry: true });
      if (Array.isArray(res?.skills)) setSkills(res.skills);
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
        if (Array.isArray(res?.alerts)) setProactiveAlerts(res.alerts);
      } catch {
        // Offline or unavailable — fail quietly
      } finally {
        setProactiveLoading(false);
      }
    },
    [language]
  );

  // Hydrate lightweight status, memory count & proactive Business Brain alerts on mount
  useEffect(() => {
    void loadPoolStatus();
    void loadMemories();
    void loadProactiveAlerts(false);
  }, [loadPoolStatus, loadMemories, loadProactiveAlerts]);

  useEffect(() => {
    if (activeModal === 'pool') void loadPoolStatus();
    if (activeModal === 'memories') void loadMemories();
    if (activeModal === 'skills' && skills.length === 0) void loadSkills();
  }, [activeModal, loadPoolStatus, loadMemories, loadSkills, skills.length]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && activeModal !== 'none') setActiveModal('none');
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeModal]);

  const totalCloudKeys = useMemo(() => {
    if (!pool) return null;
    return (
      pool.gemini.totalKeys +
      pool.groq.totalKeys +
      (pool.openrouter?.totalKeys || 0) +
      (pool.cerebras?.totalKeys || 0) +
      (pool.mistral?.totalKeys || 0) +
      (pool.github?.totalKeys || 0) +
      (pool.storeKeys?.gemini || 0) +
      (pool.storeKeys?.groq || 0)
    );
  }, [pool]);

  const handleSaveStoreKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingKeys) return;
    const payload: { gemini_keys?: string; groq_keys?: string } = {};
    if (geminiKeyInput.trim()) payload.gemini_keys = geminiKeyInput.trim();
    if (groqKeyInput.trim()) payload.groq_keys = groqKeyInput.trim();
    if (!payload.gemini_keys && !payload.groq_keys) return;
    setSavingKeys(true);
    try {
      await api.put('/agent/keys', payload, { timeout: 10_000, noRetry: true });
      setGeminiKeyInput('');
      setGroqKeyInput('');
      toast.success(t('agent.keysSaved'));
      await loadPoolStatus();
    } catch (err: any) {
      toast.error(err?.message || t('agent.error'));
    } finally {
      setSavingKeys(false);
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

  const sendMessage = useCallback(
    async (text: string, opts?: { voiceTriggered?: boolean }) => {
      const clean = text.trim();
      const currentAtt = attachment;
      if ((!clean && !currentAtt) || loading) return;
      stopSpeaking();

      const targetThreadId = activeThreadId || `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      if (!activeThreadId) setActiveThreadId(targetThreadId);

      const userMsg: AgentMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: clean || currentAtt?.name || '',
        attachment_name: currentAtt?.name,
        created_at: new Date().toISOString(),
      };

      const priorMessages = activeThreadId
        ? threads.find((th) => th.id === activeThreadId)?.messages || []
        : [];

      appendMessageToThread(targetThreadId, userMsg, clean || currentAtt?.name || t('agent.untitledChat'));
      setInput('');
      setAttachment(null);
      setLoading(true);

      try {
        const history = [...priorMessages, userMsg]
          .slice(-8)
          .map((m) => ({ role: m.role, content: m.content }));
        const res = await api.post<{
          reply: string;
          spoken_reply?: string;
          provider?: string;
          executed_tools?: AgentToolLog[];
          plan?: AgentPlanStep[];
          metrics?: AgentMetrics;
          artifacts?: AgentArtifact[];
          visuals?: AgentVisual[];
          citations?: AgentCitation[];
          actions?: AgentAction[];
          pending_confirmation?: AgentConfirmation | null;
          suggestions?: string[];
        }>(
          '/agent/chat',
          {
            message: clean,
            history,
            current_route: location.pathname,
            language,
            thread_id: targetThreadId,
            voice_mode: Boolean(opts?.voiceTriggered),
            attachment: currentAtt || undefined,
          },
          { timeout: 55_000, noRetry: true }
        );
        const msgId = `a-${Date.now()}`;
        const botMsg: AgentMessage = {
          id: msgId,
          role: 'assistant',
          content: res.reply,
          spoken_reply: res.spoken_reply,
          provider: res.provider,
          executed_tools: res.executed_tools || [],
          plan: res.plan || [],
          metrics: res.metrics,
          artifacts: res.artifacts || [],
          visuals: res.visuals || [],
          citations: res.citations || [],
          actions: res.actions || [],
          pending_confirmation: res.pending_confirmation || null,
          suggestions: res.suggestions || [],
          created_at: new Date().toISOString(),
        };
        appendMessageToThread(targetThreadId, botMsg);
        if (opts?.voiceTriggered && voiceReplyEnabled && (res.spoken_reply || res.reply)) {
          speakText(res.spoken_reply || res.reply, msgId);
        }
        if (res.executed_tools?.some((tl) => tl.tool === 'save_memory' || tl.tool === 'delete_memory')) {
          void loadMemories();
        }
      } catch (err: any) {
        appendMessageToThread(targetThreadId, {
          id: `e-${Date.now()}`,
          role: 'assistant',
          content: err?.message || t('agent.error'),
          provider: 'Error',
          created_at: new Date().toISOString(),
        });
      } finally {
        setLoading(false);
      }
    },
    [
      attachment,
      loading,
      activeThreadId,
      threads,
      appendMessageToThread,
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
    setThreads((prev) => prev.filter((th) => th.id !== threadId));
    if (activeThreadId === threadId) setActiveThreadId(null);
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
              className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline shrink-0"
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
                <span className="truncate">{t('agent.enginePill')}</span>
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
              <button
                type="submit"
                disabled={loading || (!input.trim() && !attachment)}
                aria-label={t('agent.send')}
                className="w-8 h-8 rounded-full flex items-center justify-center bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 hover:bg-black dark:hover:bg-white disabled:opacity-30 transition shadow-sm"
              >
                {loading ? <Loader2 size={14} className="animate-spin" /> : <ArrowUp size={15} />}
              </button>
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
                      return (
                        <div
                          key={th.id}
                          onClick={() => {
                            setActiveThreadId(th.id);
                            if (compact || (typeof window !== 'undefined' && window.innerWidth < 768)) {
                              setSidebarOpen(false);
                            }
                          }}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              setActiveThreadId(th.id);
                              if (compact || (typeof window !== 'undefined' && window.innerWidth < 768)) {
                                setSidebarOpen(false);
                              }
                            }
                          }}
                          className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs cursor-pointer transition ${
                            isActive
                              ? 'bg-white dark:bg-stone-800 text-ink-900 dark:text-ink-50 font-semibold shadow-sm border border-stone-200/70 dark:border-stone-700'
                              : 'text-stone-600 dark:text-stone-300 hover:bg-stone-200/50 dark:hover:bg-stone-800/60'
                          }`}
                        >
                          <span className="truncate">{th.title || t('agent.untitledChat')}</span>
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
          <div className="flex-1 overflow-y-auto flex flex-col items-center justify-center px-4 sm:px-8 py-8">
            <div className={`w-full ${compact ? 'max-w-md' : 'max-w-2xl'} mx-auto flex flex-col items-center space-y-6`}>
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
                      className="text-stone-400 hover:text-stone-800 dark:hover:text-stone-100 transition p-1"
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
                        <div className="magida-orb-sm w-6 h-6 shrink-0 mt-0.5" aria-hidden="true" />
                        <div className="min-w-0 flex-1 space-y-3">
                          <div className="text-sm leading-relaxed text-ink-900 dark:text-ink-50 whitespace-pre-wrap break-words">
                            {msg.content}
                          </div>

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
                              {Array.isArray((msg.pending_confirmation.preview as any)?.changes) && (
                                <div className="rounded-xl bg-white/80 dark:bg-stone-900/80 border border-amber-200/60 dark:border-amber-800/50 p-2 space-y-1 text-[11px]">
                                  {((msg.pending_confirmation.preview as any).changes as any[]).slice(0, 6).map((ch, ci) => (
                                    <div key={ci} className="flex items-center justify-between gap-2 text-stone-700 dark:text-stone-200">
                                      <span className="truncate font-medium">{ch.name}</span>
                                      <span className="font-mono font-semibold shrink-0">
                                        {Number(ch.old_price).toLocaleString()} → {Number(ch.new_price).toLocaleString()}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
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

                          {/* Provider, Efficiency Telemetry, Spoken Playback & Tools Metadata Strip */}
                          {msg.provider && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/60 dark:border-emerald-800/60">
                                <Zap size={9} className="text-amber-500" />
                                {msg.provider}
                              </span>
                              {msg.metrics && (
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
                              {msg.metrics && (msg.metrics.parallel_batches || 0) > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300">
                                  <Layers size={9} />
                                  {t('agent.metricsParallel', { count: msg.metrics.parallel_batches || 0 })}
                                </span>
                              )}
                              {msg.metrics && (msg.metrics.cache_hits || 0) > 0 && (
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
                              {msg.executed_tools?.map((tl, idx) => (
                                <span
                                  key={idx}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono bg-stone-100 dark:bg-stone-800 text-stone-500 dark:text-stone-300"
                                >
                                  <Wrench size={9} />
                                  {tl.tool}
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

                {loading && (
                  <div className="flex items-center gap-3">
                    <div className="magida-orb-sm magida-orb-thinking w-6 h-6 shrink-0" aria-hidden="true" />
                    <span className="text-xs font-medium text-stone-500">{t('agent.thinking')}</span>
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
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-stone-500">
                      <span>{pool ? t('agent.poolRotations', { count: pool.stats.keyRotations }) : ''}</span>
                      {pool && typeof pool.stats.totalTokens === 'number' && (
                        <>
                          <span>·</span>
                          <span className="font-mono">{t('agent.poolTokensUsed', { tokens: pool.stats.totalTokens.toLocaleString() })}</span>
                        </>
                      )}
                      {pool && typeof pool.stats.deterministicZeroToken === 'number' && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-emerald-600 dark:text-emerald-400">
                            {t('agent.poolZeroTurns', { count: pool.stats.deterministicZeroToken })}
                          </span>
                        </>
                      )}
                      {pool && typeof pool.stats.avgLatencyMs === 'number' && pool.stats.avgLatencyMs > 0 && (
                        <>
                          <span>·</span>
                          <span className="font-mono">{t('agent.poolAvgLatency', { ms: pool.stats.avgLatencyMs })}</span>
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadPoolStatus()}
                      className="inline-flex items-center gap-1 text-stone-500 hover:text-stone-900 dark:hover:text-stone-100"
                    >
                      <RefreshCw size={12} />
                      <span>{t('agent.poolRefresh')}</span>
                    </button>
                  </div>

                  {pool && (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        <PoolChip
                          label="Gemini"
                          healthy={pool.gemini.healthyKeys + (pool.storeKeys?.gemini || 0)}
                          total={pool.gemini.totalKeys + (pool.storeKeys?.gemini || 0)}
                          models={pool.gemini.models?.length || 1}
                          t={t}
                        />
                        <PoolChip
                          label="Groq"
                          healthy={pool.groq.healthyKeys + (pool.storeKeys?.groq || 0)}
                          total={pool.groq.totalKeys + (pool.storeKeys?.groq || 0)}
                          models={pool.groq.models?.length || 1}
                          t={t}
                        />
                        <PoolChip
                          label="OpenRouter"
                          healthy={pool.openrouter?.healthyKeys || 0}
                          total={pool.openrouter?.totalKeys || 0}
                          models={pool.openrouter?.models?.length || 0}
                          t={t}
                        />
                        <PoolChip
                          label="Cerebras"
                          healthy={pool.cerebras?.healthyKeys || 0}
                          total={pool.cerebras?.totalKeys || 0}
                          models={pool.cerebras?.models?.length || 0}
                          t={t}
                        />
                        <PoolChip
                          label="Mistral"
                          healthy={pool.mistral?.healthyKeys || 0}
                          total={pool.mistral?.totalKeys || 0}
                          models={pool.mistral?.models?.length || 0}
                          t={t}
                        />
                        <PoolChip
                          label="GitHub"
                          healthy={pool.github?.healthyKeys || 0}
                          total={pool.github?.totalKeys || 0}
                          models={pool.github?.models?.length || 0}
                          t={t}
                        />
                      </div>
                      {!hasCloudKeys && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed">
                          {t('agent.poolNoCloud')}
                        </p>
                      )}
                    </>
                  )}

                  {user?.role === 'admin' && (
                    <form
                      onSubmit={handleSaveStoreKeys}
                      className="pt-3 border-t border-stone-200/70 dark:border-stone-800 space-y-2.5"
                    >
                      <div className="flex items-center gap-1.5 font-bold text-ink-900 dark:text-ink-50">
                        <KeyRound size={13} className="text-emerald-600" />
                        <span>{t('agent.keysTitle')}</span>
                      </div>
                      <p className="text-[11px] text-stone-500">{t('agent.keysHint')}</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="password"
                          value={geminiKeyInput}
                          onChange={(e) => setGeminiKeyInput(e.target.value)}
                          placeholder={t('agent.keysGeminiPlaceholder')}
                          className="input !py-2 text-xs"
                          autoComplete="off"
                        />
                        <input
                          type="password"
                          value={groqKeyInput}
                          onChange={(e) => setGroqKeyInput(e.target.value)}
                          placeholder={t('agent.keysGroqPlaceholder')}
                          className="input !py-2 text-xs"
                          autoComplete="off"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={savingKeys || (!geminiKeyInput.trim() && !groqKeyInput.trim())}
                        className="pill-action text-xs !py-2 !px-4"
                      >
                        {savingKeys && <Loader2 size={12} className="animate-spin" />}
                        <span>{t('agent.keysSave')}</span>
                      </button>
                    </form>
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
              <div className="text-xs font-bold tabular-nums text-ink-900 dark:text-ink-50 truncate mt-0.5">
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

function PoolChip({
  label,
  healthy,
  total,
  models,
  t,
}: {
  label: string;
  healthy: number;
  total: number;
  models: number;
  t: (k: TranslationKey, v?: any) => string;
}) {
  return (
    <div className="px-3 py-2 rounded-2xl bg-stone-50 dark:bg-stone-800 border border-stone-200/70 dark:border-stone-700/70">
      <div className="flex items-center justify-between gap-1">
        <span className="font-bold text-xs text-ink-900 dark:text-ink-50">{label}</span>
        <span
          className={`w-2 h-2 rounded-full ${
            total === 0 ? 'bg-stone-300 dark:bg-stone-600' : healthy > 0 ? 'bg-emerald-500' : 'bg-amber-500'
          }`}
        />
      </div>
      <div className="text-[10px] text-stone-500 mt-0.5">
        {t('agent.poolKeys', { healthy, total, models })}
      </div>
    </div>
  );
}
