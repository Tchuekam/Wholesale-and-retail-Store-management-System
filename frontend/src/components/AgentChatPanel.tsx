import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Sparkles,
  Send,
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
  RotateCcw,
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
  kind: 'navigate';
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
  columns?: { key: string; label: string }[];
  rows?: Record<string, any>[];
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
  attachment_name?: string;
  provider?: string;
  executed_tools?: AgentToolLog[];
  artifacts?: AgentArtifact[];
  visuals?: AgentVisual[];
  citations?: AgentCitation[];
  actions?: AgentAction[];
  pending_confirmation?: AgentConfirmation | null;
  suggestions?: string[];
  created_at: string;
}

interface PoolSnapshot {
  gemini: { totalKeys: number; healthyKeys: number; models?: string[] };
  groq: { totalKeys: number; healthyKeys: number; models?: string[] };
  openrouter?: { totalKeys: number; healthyKeys: number; models?: string[] };
  cerebras?: { totalKeys: number; healthyKeys: number; models?: string[] };
  mistral?: { totalKeys: number; healthyKeys: number; models?: string[] };
  github?: { totalKeys: number; healthyKeys: number; models?: string[] };
  storeKeys?: { gemini: number; groq: number };
  stats: { keyRotations: number; modelFallbacks?: number; totalRequests: number };
}

interface StoreMemoryItem {
  memory_key: string;
  memory_value: string;
  updated_at?: string;
}

const QUICK_PROMPTS: TranslationKey[] = [
  'agent.qExecPack',
  'agent.qAnomalies',
  'agent.qCompareStores',
  'agent.qBasketPairs',
  'agent.qPeakHours',
  'agent.qAbc',
  'agent.qReorderPo',
  'agent.qFx',
  'agent.qHealth',
  'agent.qDeepResearch',
  'agent.qInventoryCsv',
  'agent.qPool',
];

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

export function AgentChatPanel({
  compact = false,
  onNavigate,
  externalPrompt,
}: {
  compact?: boolean;
  onNavigate?: () => void;
  externalPrompt?: { text: string; id: number } | null;
}) {
  const { store, user } = useAuth();
  const { language, t } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const storageKey = `magida_agent_history_${store?.id || 1}`;

  const [messages, setMessages] = useState<AgentMessage[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw ? (JSON.parse(raw) as AgentMessage[]) : [];
    } catch {
      return [];
    }
  });
  const [input, setInput] = useState('');
  const [attachment, setAttachment] = useState<AgentAttachment | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirmBusyId, setConfirmBusyId] = useState<string | null>(null);
  const [showPool, setShowPool] = useState(false);
  const [pool, setPool] = useState<PoolSnapshot | null>(null);
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [groqKeyInput, setGroqKeyInput] = useState('');
  const [savingKeys, setSavingKeys] = useState(false);
  const [showMemories, setShowMemories] = useState(false);
  const [memories, setMemories] = useState<StoreMemoryItem[]>([]);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<any>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastExternalPromptId = useRef<number>(0);

  const speechSupported =
    typeof window !== 'undefined' &&
    Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

  useEffect(() => {
    try {
      // Keep last 25 messages without embedding huge printable HTML strings repeatedly in localStorage
      const slim = messages.slice(-25).map((m) => ({
        ...m,
        artifacts: m.artifacts?.slice(0, 3),
      }));
      localStorage.setItem(storageKey, JSON.stringify(slim));
    } catch {}
  }, [messages, storageKey]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, loading]);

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

  useEffect(() => {
    if (showPool) void loadPoolStatus();
  }, [showPool, loadPoolStatus]);

  useEffect(() => {
    if (showMemories) void loadMemories();
  }, [showMemories, loadMemories]);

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

  const sendMessage = useCallback(
    async (text: string) => {
      const clean = text.trim();
      const currentAtt = attachment;
      if ((!clean && !currentAtt) || loading) return;
      const userMsg: AgentMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: clean || currentAtt?.name || '',
        attachment_name: currentAtt?.name,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMsg]);
      setInput('');
      setAttachment(null);
      setLoading(true);
      try {
        const history = [...messages, userMsg]
          .slice(-8)
          .map((m) => ({ role: m.role, content: m.content }));
        const res = await api.post<{
          reply: string;
          provider?: string;
          executed_tools?: AgentToolLog[];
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
            attachment: currentAtt || undefined,
          },
          { timeout: 55_000, noRetry: true }
        );
        const botMsg: AgentMessage = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: res.reply,
          provider: res.provider,
          executed_tools: res.executed_tools || [],
          artifacts: res.artifacts || [],
          visuals: res.visuals || [],
          citations: res.citations || [],
          actions: res.actions || [],
          pending_confirmation: res.pending_confirmation || null,
          suggestions: res.suggestions || [],
          created_at: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, botMsg]);
        if (showMemories && res.executed_tools?.some((tl) => tl.tool === 'save_memory' || tl.tool === 'delete_memory')) {
          void loadMemories();
        }
      } catch (err: any) {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            content: err?.message || t('agent.error'),
            provider: 'Error',
            created_at: new Date().toISOString(),
          },
        ]);
      } finally {
        setLoading(false);
      }
    },
    [attachment, loading, messages, location.pathname, language, t, showMemories, loadMemories]
  );

  useEffect(() => {
    if (externalPrompt && externalPrompt.id !== lastExternalPromptId.current && externalPrompt.text) {
      lastExternalPromptId.current = externalPrompt.id;
      void sendMessage(externalPrompt.text);
    }
  }, [externalPrompt, sendMessage]);

  async function handleConfirm(msgId: string, conf: AgentConfirmation) {
    setConfirmBusyId(msgId);
    try {
      const res = await api.post<{ ok: boolean; summary: string; result: any }>(
        '/agent/confirm',
        { token: conf.token, language },
        { timeout: 25_000, noRetry: true }
      );
      toast.success(t('agent.approved'));
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId && m.pending_confirmation
            ? {
                ...m,
                pending_confirmation: { ...m.pending_confirmation, resolved: 'approved' },
                actions: res.result?.navigate
                  ? [...(m.actions || []), { kind: 'navigate', to: res.result.navigate, label: res.result.navigate }]
                  : m.actions,
              }
            : m
        )
      );
    } catch (err: any) {
      toast.error(err?.message || t('agent.error'));
    } finally {
      setConfirmBusyId(null);
    }
  }

  function handleCancelConfirm(msgId: string) {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.pending_confirmation
          ? { ...m, pending_confirmation: { ...m.pending_confirmation, resolved: 'cancelled' } }
          : m
      )
    );
    toast.info(t('agent.cancelled'));
  }

  function toggleVoice() {
    if (!speechSupported) return;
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
      const transcript = e?.results?.[0]?.[0]?.transcript;
      if (transcript) {
        setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  function clearChat() {
    setMessages([]);
    try {
      localStorage.removeItem(storageKey);
    } catch {}
  }

  const totalCloudKeys = pool
    ? pool.gemini.totalKeys +
      pool.groq.totalKeys +
      (pool.openrouter?.totalKeys || 0) +
      (pool.cerebras?.totalKeys || 0) +
      (pool.mistral?.totalKeys || 0) +
      (pool.github?.totalKeys || 0) +
      (pool.storeKeys?.gemini || 0) +
      (pool.storeKeys?.groq || 0)
    : null;

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-stone-200/70 dark:border-stone-800 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => {
              setShowPool((v) => !v);
              setShowMemories(false);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-[11px] font-semibold text-stone-700 dark:text-stone-300 transition"
          >
            <Zap size={12} className="text-amber-500 shrink-0" />
            <span>{t('agent.poolTitle')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowMemories((v) => !v);
              setShowPool(false);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-[11px] font-semibold text-stone-700 dark:text-stone-300 transition"
          >
            <Brain size={12} className="text-indigo-500 shrink-0" />
            <span>{t('agent.memoriesTitle')}</span>
          </button>
        </div>

        {messages.length > 0 && (
          <button
            type="button"
            onClick={clearChat}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition shrink-0"
          >
            <RotateCcw size={11} />
            <span>{t('agent.newChat')}</span>
          </button>
        )}
      </div>

      {/* Collapsible Multi-Provider Fallback Pool Health + Admin Key Form */}
      {showPool && (
        <div className="px-3 py-2.5 border-b border-stone-200/70 dark:border-stone-800 bg-stone-50/80 dark:bg-stone-900/60 space-y-2.5 text-[11px] shrink-0 max-h-[280px] overflow-y-auto">
          <div className="flex items-center justify-between">
            <span className="font-bold text-ink-900 dark:text-ink-50">{t('agent.poolTitle')}</span>
            <button
              type="button"
              onClick={loadPoolStatus}
              className="inline-flex items-center gap-1 text-stone-500 hover:text-stone-900 dark:hover:text-stone-100"
            >
              <RefreshCw size={11} />
              <span>{t('agent.poolRefresh')}</span>
            </button>
          </div>
          {pool && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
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
              <div className="flex items-center justify-between text-[10px] text-stone-500">
                <span>{t('agent.poolRotations', { count: pool.stats.keyRotations })}</span>
                <span>{pool.stats.totalRequests} req</span>
              </div>
              {totalCloudKeys === 0 && (
                <p className="text-[10px] text-amber-700 dark:text-amber-300 leading-relaxed">
                  {t('agent.poolNoCloud')}
                </p>
              )}
            </>
          )}

          {user?.role === 'admin' && (
            <form onSubmit={handleSaveStoreKeys} className="pt-2 border-t border-stone-200/70 dark:border-stone-800 space-y-1.5">
              <div className="flex items-center gap-1.5 font-bold text-ink-900 dark:text-ink-50">
                <KeyRound size={11} className="text-stone-500" />
                <span>{t('agent.keysTitle')}</span>
              </div>
              <p className="text-[10px] text-stone-500">{t('agent.keysHint')}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <input
                  type="password"
                  value={geminiKeyInput}
                  onChange={(e) => setGeminiKeyInput(e.target.value)}
                  placeholder={t('agent.keysGeminiPlaceholder')}
                  className="input !py-1.5 text-[11px]"
                  autoComplete="off"
                />
                <input
                  type="password"
                  value={groqKeyInput}
                  onChange={(e) => setGroqKeyInput(e.target.value)}
                  placeholder={t('agent.keysGroqPlaceholder')}
                  className="input !py-1.5 text-[11px]"
                  autoComplete="off"
                />
              </div>
              <button
                type="submit"
                disabled={savingKeys || (!geminiKeyInput.trim() && !groqKeyInput.trim())}
                className="pill-action text-[11px] !py-1 !px-3"
              >
                {savingKeys && <Loader2 size={11} className="animate-spin" />}
                <span>{t('agent.keysSave')}</span>
              </button>
            </form>
          )}
        </div>
      )}

      {/* Collapsible Store Memory Drawer */}
      {showMemories && (
        <div className="px-3 py-2.5 border-b border-stone-200/70 dark:border-stone-800 bg-stone-50/80 dark:bg-stone-900/60 space-y-2 text-[11px] shrink-0 max-h-[220px] overflow-y-auto">
          <div className="flex items-center justify-between">
            <span className="font-bold text-ink-900 dark:text-ink-50">{t('agent.memoriesTitle')}</span>
            <button
              type="button"
              onClick={loadMemories}
              className="inline-flex items-center gap-1 text-stone-500 hover:text-stone-900 dark:hover:text-stone-100"
            >
              <RefreshCw size={11} />
              <span>{t('agent.poolRefresh')}</span>
            </button>
          </div>
          {memories.length === 0 ? (
            <p className="text-[11px] text-stone-500 leading-relaxed">{t('agent.memoriesEmpty')}</p>
          ) : (
            <div className="space-y-1.5">
              {memories.map((m) => (
                <div
                  key={m.memory_key}
                  className="flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white dark:bg-stone-800 border border-stone-200/60 dark:border-stone-700/60"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-[10px] font-bold text-indigo-700 dark:text-indigo-300 truncate">
                      {m.memory_key}
                    </div>
                    <div className="text-[11px] text-stone-700 dark:text-stone-200 break-words">
                      {m.memory_value}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteMemory(m.memory_key)}
                    aria-label={t('agent.memoryDeleted')}
                    className="p-1 text-stone-400 hover:text-rose-600 transition shrink-0"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Conversation Body */}
      <div
        ref={scrollRef}
        className={`flex-1 overflow-y-auto px-3 py-4 space-y-4 ${compact ? 'min-h-[220px]' : 'min-h-[340px]'}`}
      >
        {messages.length === 0 ? (
          <div className="space-y-4 py-4">
            <div className="text-center space-y-2 max-w-sm mx-auto">
              <div className="w-11 h-11 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center mx-auto shadow-sm">
                <Sparkles size={20} />
              </div>
              <h3 className="text-sm font-bold text-ink-900 dark:text-ink-50">{t('agent.welcomeTitle')}</h3>
              <p className="text-xs text-stone-500 leading-relaxed">{t('agent.welcomeBody')}</p>
            </div>
            <div className="flex flex-wrap gap-1.5 justify-center">
              {QUICK_PROMPTS.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => void sendMessage(t(key))}
                  className="chip chip-off !min-h-[30px] !py-1 !px-3 text-[11px]"
                >
                  {t(key)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col gap-2 ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                  msg.role === 'user'
                    ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 font-medium'
                    : 'bg-stone-100 dark:bg-stone-800/80 text-ink-900 dark:text-ink-50 border border-stone-200/60 dark:border-stone-700/60'
                }`}
              >
                {msg.attachment_name && (
                  <div className="inline-flex items-center gap-1 mb-1 px-2 py-0.5 rounded-full bg-white/15 dark:bg-black/15 text-[10px] font-mono">
                    <Paperclip size={10} />
                    <span className="truncate max-w-[180px]">{msg.attachment_name}</span>
                  </div>
                )}
                <div>{msg.content}</div>
              </div>

              {/* Inline Visual Analytics Blocks (KPI Grids, Bar Charts, Tables) */}
              {msg.visuals && msg.visuals.length > 0 && (
                <div className="w-full max-w-[94%] space-y-2">
                  {msg.visuals.map((v, vi) => (
                    <VisualBlock key={vi} visual={v} />
                  ))}
                </div>
              )}

              {msg.role === 'assistant' && msg.provider && (
                <div className="flex flex-wrap items-center gap-1.5 px-1">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/60 dark:border-indigo-800/60">
                    <Zap size={9} className="text-amber-500" />
                    {msg.provider}
                  </span>
                  {msg.executed_tools?.map((tl, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300"
                    >
                      <Wrench size={9} />
                      {tl.tool}
                    </span>
                  ))}
                </div>
              )}

              {/* Confirmation Card for High-Impact Actions */}
              {msg.pending_confirmation && (
                <div className="w-full max-w-[94%] rounded-2xl p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 space-y-2.5">
                  <div className="flex items-start gap-2 text-xs font-bold text-amber-900 dark:text-amber-200">
                    <ShieldAlert size={15} className="shrink-0 mt-0.5" />
                    <div>
                      <div className="text-[10px] uppercase tracking-wider opacity-75">{t('agent.confirmNeeded')}</div>
                      <div>{msg.pending_confirmation.summary}</div>
                    </div>
                  </div>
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
                        className="pill-action text-xs !py-1.5 !px-3"
                      >
                        {confirmBusyId === msg.id && <Loader2 size={12} className="animate-spin" />}
                        <span>{t('agent.approve')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={confirmBusyId === msg.id}
                        onClick={() => handleCancelConfirm(msg.id)}
                        className="btn-secondary text-xs !py-1.5 !px-3 rounded-full"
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
                  className="w-full max-w-[94%] inset-well p-3 flex flex-col gap-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText size={16} className="text-stone-600 dark:text-stone-300 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">{art.title}</div>
                      <div className="text-[10px] font-mono text-stone-500 truncate">{art.filename}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => downloadArtifact(art)}
                      className="pill-action text-[11px] !py-1 !px-3"
                    >
                      <Download size={12} />
                      <span>{t('agent.download')}</span>
                    </button>
                    {art.format === 'html' && (
                      <button
                        type="button"
                        onClick={() => printHtmlArtifact(art)}
                        className="btn-secondary text-[11px] !py-1 !px-3 rounded-full"
                      >
                        <Printer size={12} />
                        <span>{t('agent.printPdf')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(art.content).then(() => toast.success(t('agent.copied'))).catch(() => {});
                      }}
                      className="btn-secondary text-[11px] !py-1 !px-3 rounded-full"
                    >
                      <Copy size={12} />
                      <span>{t('agent.copy')}</span>
                    </button>
                  </div>
                </div>
              ))}

              {/* Web Research Citations */}
              {msg.citations && msg.citations.length > 0 && (
                <div className="w-full max-w-[94%] space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400 px-1">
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

              {/* App Navigation Actions */}
              {msg.actions && msg.actions.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {msg.actions.map((a, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        navigate(a.to);
                        onNavigate?.();
                      }}
                      className="btn-secondary text-[11px] !py-1 !px-3 rounded-full"
                    >
                      <span>{t('agent.openScreen', { label: a.label })}</span>
                      <ArrowRight size={11} />
                    </button>
                  ))}
                </div>
              )}

              {/* Follow-up Suggestions */}
              {msg.suggestions && msg.suggestions.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {msg.suggestions.map((s, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => void sendMessage(s)}
                      className="chip chip-off !min-h-[26px] !py-0.5 !px-2.5 text-[10px]"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}

        {loading && (
          <div className="flex items-center gap-2 text-xs text-stone-500 px-2">
            <Loader2 size={14} className="animate-spin text-stone-800 dark:text-stone-200" />
            <span>{t('agent.thinking')}</span>
          </div>
        )}
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage(input);
        }}
        className="p-3 border-t border-stone-200/70 dark:border-stone-800 shrink-0 bg-white/90 dark:bg-stone-900/90 space-y-2"
      >
        {attachment && (
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/70 text-[11px] font-medium max-w-full">
            {attachment.kind === 'image' ? <ImageIcon size={12} className="shrink-0" /> : <FileText size={12} className="shrink-0" />}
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
        <div className="flex items-center gap-2">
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
            className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700 transition"
          >
            <Paperclip size={15} />
          </button>
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t('agent.placeholder')}
            maxLength={1500}
            className="input !py-2 text-xs flex-1 min-w-0"
          />
          {speechSupported && (
            <button
              type="button"
              onClick={toggleVoice}
              aria-label={listening ? t('agent.voiceStop') : t('agent.voiceStart')}
              className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition ${
                listening
                  ? 'bg-rose-600 text-white'
                  : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
              }`}
            >
              {listening ? <MicOff size={15} /> : <Mic size={15} />}
            </button>
          )}
          <button
            type="submit"
            disabled={loading || (!input.trim() && !attachment)}
            className="pill-action !py-2 !px-3.5 shrink-0"
            aria-label={t('agent.send')}
          >
            {loading ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
          </button>
        </div>
      </form>
    </div>
  );
}

function VisualBlock({ visual }: { visual: AgentVisual }) {
  if (visual.kind === 'kpi_grid' && Array.isArray(visual.items) && visual.items.length > 0) {
    return (
      <div className="inset-well p-2.5 space-y-2">
        {visual.title && (
          <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500">{visual.title}</div>
        )}
        <div className="grid grid-cols-2 gap-1.5">
          {visual.items.map((item, idx) => (
            <div
              key={idx}
              className="px-2.5 py-2 rounded-xl bg-white dark:bg-stone-900 border border-stone-200/60 dark:border-stone-700/60"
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
      <div className="inset-well p-2.5 space-y-2">
        {visual.title && (
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-stone-500">
            <BarChart3 size={11} />
            <span className="truncate">{visual.title}</span>
          </div>
        )}
        <div className="space-y-1.5">
          {visual.data.slice(0, 10).map((d, idx) => {
            const pct = Math.max(2, Math.round((Math.max(0, Number(d.value) || 0) / maxVal) * 100));
            return (
              <div key={idx} className="space-y-0.5">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium text-ink-900 dark:text-ink-50 truncate">{d.label}</span>
                  <span className="font-bold tabular-nums text-stone-600 dark:text-stone-300 shrink-0">
                    {Number(d.value || 0).toLocaleString()}
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-stone-200/80 dark:bg-stone-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-stone-900 dark:bg-stone-200"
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
    return (
      <div className="inset-well p-2.5 space-y-2 overflow-hidden">
        {visual.title && (
          <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500">{visual.title}</div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] border-collapse">
            <thead>
              <tr className="border-b border-stone-200/70 dark:border-stone-700/70 text-left text-[10px] text-stone-500 uppercase">
                {visual.columns.map((c) => (
                  <th key={c.key} className="py-1 pr-2 font-semibold">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visual.rows.slice(0, 10).map((row, ri) => (
                <tr key={ri} className="border-b border-stone-200/40 dark:border-stone-800/60 last:border-b-0">
                  {visual.columns!.map((c) => {
                    const val = String(row?.[c.key] ?? '');
                    const isPass = val === 'PASS';
                    const isWarn = val === 'ACTION NEEDED';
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
    <div className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-stone-800 border border-stone-200/60 dark:border-stone-700/60">
      <div className="flex items-center justify-between gap-1">
        <span className="font-bold text-ink-900 dark:text-ink-50">{label}</span>
        <span className={`w-2 h-2 rounded-full ${total === 0 ? 'bg-stone-300 dark:bg-stone-600' : healthy > 0 ? 'bg-emerald-500' : 'bg-amber-500'}`} />
      </div>
      <div className="text-[10px] text-stone-500 mt-0.5">
        {t('agent.poolKeys', { healthy, total, models })}
      </div>
    </div>
  );
}
