import React, { createContext, useCallback, useContext, useState } from 'react';
import {
  CheckCircle2, AlertTriangle, X, ChevronLeft, ChevronRight,
  Monitor, Smartphone, Globe,
} from 'lucide-react';
import { platformLabel } from '../lib/format';

// ─── Toast System ─────────────────────────────────────────────────────────────

type ToastKind = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

const ToastCtx = createContext<{
  push: (message: string, kind?: ToastKind) => void;
}>({ push: () => {} });

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const push = useCallback((message: string, kind: ToastKind = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  return (
    <ToastCtx.Provider value={{ push }}>
      {children}
      <div className="fixed bottom-20 md:bottom-6 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-2xl shadow-float border text-xs font-semibold animate-toast-in ${
              t.kind === 'success'
                ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 border-stone-800'
                : t.kind === 'error'
                  ? 'bg-rose-600 text-white border-rose-500'
                  : 'bg-white dark:bg-stone-900 text-ink-900 dark:text-ink-50 border-stone-200 dark:border-stone-800'
            }`}
          >
            {t.kind === 'error' ? <AlertTriangle size={15} className="shrink-0" /> : <CheckCircle2 size={15} className="shrink-0" />}
            <span className="flex-1 min-w-0 truncate">{t.message}</span>
            <button
              onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
              className="opacity-60 hover:opacity-100"
            >
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  return useContext(ToastCtx);
}

// ─── StatCard (Exact Magida Dashboard StatCard) ──────────────────────────────

export function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  badge,
  badgeTone = 'success',
}: {
  icon: React.ComponentType<any>;
  label: string;
  value: string | number;
  hint?: string;
  badge?: string;
  badgeTone?: 'success' | 'warning' | 'danger' | 'info' | 'neutral';
}) {
  return (
    <div className="card p-4 sm:p-5 flex flex-col justify-between">
      <div className="flex items-center justify-between mb-3">
        <div className="w-9 h-9 rounded-2xl bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 flex items-center justify-center shadow-xs">
          <Icon size={17} strokeWidth={2.2} />
        </div>
        {badge && <span className={`badge badge-${badgeTone} text-[10px]`}>{badge}</span>}
      </div>
      <div>
        <div className="meta-label mb-0.5">{label}</div>
        <div className="font-display font-extrabold text-xl sm:text-2xl text-ink-900 dark:text-ink-50 tabular-nums truncate">
          {value}
        </div>
        {hint && <div className="text-[11px] text-stone-400 mt-1 truncate">{hint}</div>}
      </div>
    </div>
  );
}

// ─── SectionCard ──────────────────────────────────────────────────────────────

export function SectionCard({
  title,
  icon,
  action,
  children,
  className = '',
}: {
  title: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`card p-5 sm:p-6 ${className}`}>
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2 min-w-0">
          {icon}
          <h2 className="section-title truncate">{title}</h2>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </div>
  );
}

// ─── EmptyState ───────────────────────────────────────────────────────────────

export function EmptyState({
  icon: Icon,
  title,
  body,
  action,
}: {
  icon: React.ComponentType<any>;
  title: string;
  body?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center text-center gap-2 py-12 px-6">
      <div className="w-12 h-12 rounded-2xl bg-stone-100 dark:bg-stone-800 text-stone-500 flex items-center justify-center mb-1">
        <Icon size={22} />
      </div>
      <div className="font-display font-bold text-sm text-ink-900 dark:text-ink-50">{title}</div>
      {body && <p className="text-xs text-stone-400 max-w-xs">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

// ─── SkeletonPage ─────────────────────────────────────────────────────────────

export function SkeletonPage() {
  return (
    <div className="space-y-6 max-w-7xl animate-pulse">
      <div className="flex items-center justify-between">
        <div className="h-8 w-52 rounded-2xl bg-stone-200/70 dark:bg-stone-800" />
        <div className="h-9 w-28 rounded-full bg-stone-200/70 dark:bg-stone-800" />
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="card p-5 h-32 bg-white/80 dark:bg-stone-900/80" />
        ))}
      </div>
      <div className="card p-6 h-64" />
    </div>
  );
}

// ─── Modal Sheet ──────────────────────────────────────────────────────────────

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  maxWidth = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 animate-fade-in"
      style={{ backgroundColor: 'rgba(18, 20, 24, 0.45)' }}
      onClick={onClose}
    >
      <div
        className={`bg-white dark:bg-stone-900 w-full ${maxWidth} rounded-t-3xl sm:rounded-3xl shadow-float max-h-[92dvh] overflow-y-auto border border-stone-200/80 dark:border-stone-800 animate-sheet-in`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-6 py-5 border-b border-stone-200/60 dark:border-stone-800">
          <div className="min-w-0">
            <h3 className="font-display font-bold text-lg text-ink-900 dark:text-ink-50 truncate">{title}</h3>
            {subtitle && <p className="text-xs text-stone-400 mt-0.5">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-500 hover:text-ink-900 dark:hover:text-ink-50 flex items-center justify-center shrink-0 transition"
          >
            <X size={15} />
          </button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

// ─── Minimalist Micro Bar Matrix ──────────────────────────────────────────────

export function MiniBarMatrix({
  items,
  heightClass = 'h-16',
}: {
  items: { key: string; value: number; tooltip: string }[];
  heightClass?: string;
}) {
  const maxVal = Math.max(0, ...items.map((i) => i.value));
  const peakIdx = maxVal > 0 ? items.findIndex((i) => i.value === maxVal) : -1;

  return (
    <div className={`flex items-end justify-between gap-1 ${heightClass}`}>
      {items.map((item, idx) => {
        const pct = maxVal > 0 ? Math.max(item.value > 0 ? 12 : 4, Math.round((item.value / maxVal) * 100)) : 6;
        return (
          <div
            key={item.key}
            title={item.tooltip}
            className="flex-1 flex flex-col justify-end items-center h-full group"
          >
            <div
              style={{ height: `${pct}%` }}
              className={`w-full rounded-sm transition-all duration-300 ${
                idx === peakIdx && maxVal > 0
                  ? 'bg-stone-900 dark:bg-stone-100'
                  : item.value > 0
                    ? 'bg-stone-400/90 dark:bg-stone-500 group-hover:bg-stone-700'
                    : 'bg-stone-200/70 dark:bg-stone-800'
              }`}
            />
          </div>
        );
      })}
    </div>
  );
}

// ─── Status Dot & Platform Badge ──────────────────────────────────────────────

export function StatusBadge({ status }: { status: string }) {
  switch (status) {
    case 'online':
    case 'active':
      return (
        <span className="badge-success">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
          <span className="capitalize">{status}</span>
        </span>
      );
    case 'recent':
      return (
        <span className="badge-info">
          <span className="w-1.5 h-1.5 rounded-full bg-sky-500" />
          <span>Recent</span>
        </span>
      );
    case 'stale':
      return (
        <span className="badge-warning">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
          <span>Stale</span>
        </span>
      );
    case 'suspended':
    case 'blocked':
    case 'revoked':
      return (
        <span className="badge-danger">
          <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
          <span className="capitalize">{status}</span>
        </span>
      );
    default:
      return (
        <span className="badge-neutral">
          <span className="w-1.5 h-1.5 rounded-full bg-stone-400" />
          <span className="capitalize">{status || 'offline'}</span>
        </span>
      );
  }
}

export function PlatformBadge({ platform }: { platform: string }) {
  const Icon = platform === 'android_native' ? Smartphone : platform === 'mobile_web' ? Globe : Monitor;
  const tone =
    platform === 'android_native'
      ? 'badge-success'
      : platform === 'mobile_web'
        ? 'badge-info'
        : 'badge-neutral';
  return (
    <span className={tone}>
      <Icon size={11} />
      <span>{platformLabel(platform)}</span>
    </span>
  );
}

// ─── Pagination Bar ───────────────────────────────────────────────────────────

export function PaginationBar({
  page,
  limit,
  total,
  onPageChange,
}: {
  page: number;
  limit: number;
  total: number;
  onPageChange: (next: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  if (total <= limit && page === 1) return null;

  return (
    <div className="flex items-center justify-between pt-4 border-t border-stone-200/60 dark:border-stone-800 text-xs">
      <span className="text-stone-400">
        Page {page} of {totalPages} · {total} total
      </span>
      <div className="flex items-center gap-1.5">
        <button
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="btn-icon w-8 h-8"
        >
          <ChevronLeft size={14} />
        </button>
        <button
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="btn-icon w-8 h-8"
        >
          <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}
