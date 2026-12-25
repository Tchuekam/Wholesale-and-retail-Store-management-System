import React, { useEffect, useState } from 'react';
import { CloudOff, CloudUpload, RefreshCw, CheckCircle2, AlertTriangle, Lock } from 'lucide-react';
import { subscribeSyncStatus, runSync, retryFailedSyncItems, type SyncStatus } from '../lib/sync';
import { subscribeLiveStatus } from '../lib/liveSync';
import { useT } from '../lib/i18n';

/**
 * Unified connectivity & sync pill that always answers "is my work safe?"
 * while honestly surfacing Hub reachability, auth blocks, and stuck/failed items.
 */
export function SyncIndicator() {
  const t = useT();
  const [status, setStatus] = useState<SyncStatus | null>(null);

  const [live, setLive] = useState(false);

  useEffect(() => subscribeSyncStatus(setStatus), []);
  useEffect(() => subscribeLiveStatus((s) => setLive(s.connected)), []);

  if (!status) return null;

  const base =
    'flex items-center justify-center gap-1.5 rounded-full px-2.5 sm:px-3 py-1.5 text-xs font-semibold ' +
    'min-h-[38px] min-w-[38px] sm:min-h-[40px] whitespace-nowrap transition active:scale-95';

  if (!status.online) {
    const unsynced = status.pendingCount + status.failedCount;
    return (
      <button
        onClick={() => runSync({ force: true })}
        className={`${base} bg-ink/[0.06] text-ink/60`}
        title={t('sync.offlineHint')}
        aria-label={t('sync.offline')}
      >
        <CloudOff size={14} />
        <span className="hidden sm:inline">{t('sync.offline')}</span>
        {unsynced > 0 && (
          <span className="bg-ink/60 text-white rounded-full px-1.5 min-w-[18px] text-center text-[10px] tabular-nums">
            {unsynced}
          </span>
        )}
      </button>
    );
  }

  if (status.syncing) {
    return (
      <div className={`${base} bg-amber-400/15 text-amber-600`} role="status" aria-label={t('sync.syncing')}>
        <RefreshCw size={14} className="animate-spin" />
        <span className="hidden sm:inline">{t('sync.syncing')}</span>
      </div>
    );
  }

  if (status.authRequired) {
    const unsynced = status.pendingCount + status.failedCount;
    return (
      <button
        onClick={() => runSync({ force: true })}
        className={`${base} bg-amber-500/15 text-amber-700 border border-amber-500/30`}
        title={status.lastError || t('sync.pendingHint')}
        aria-label={status.lastError || t('sync.pending')}
      >
        <Lock size={14} />
        <span className="hidden sm:inline">{t('auth.signIn')}</span>
        {unsynced > 0 && (
          <span className="bg-amber-600 text-white rounded-full px-1.5 min-w-[18px] text-center text-[10px] tabular-nums">
            {unsynced}
          </span>
        )}
      </button>
    );
  }

  if (status.failedCount > 0) {
    return (
      <button
        onClick={() => retryFailedSyncItems()}
        className={`${base} bg-rose-500/15 text-rose-700 border border-rose-500/30`}
        title={status.lastError ? `${status.lastError} — Click to retry` : t('common.retry')}
        aria-label={status.lastError || t('common.retry')}
      >
        <AlertTriangle size={14} />
        <span className="tabular-nums">{status.failedCount}</span>
        <span className="hidden sm:inline">{t('common.retry')}</span>
      </button>
    );
  }

  if (status.pendingCount > 0) {
    const hasRetries = status.stuckCount > 0;
    return (
      <button
        onClick={() => runSync({ force: true })}
        className={`${base} ${hasRetries ? 'bg-amber-500/20 text-amber-700 border border-amber-500/30' : 'bg-amber-400/15 text-amber-600'}`}
        title={status.lastError || t('sync.pendingHint')}
        aria-label={t('sync.pending')}
      >
        {hasRetries ? <AlertTriangle size={14} /> : <CloudUpload size={14} />}
        <span className="tabular-nums">{status.pendingCount}</span>
        <span className="hidden sm:inline">{t('sync.pending')}</span>
      </button>
    );
  }

  return (
    <button
      onClick={() => runSync({ force: true })}
      className={`${base} bg-royal-100 text-royal-600`}
      title={[
        status.lastSyncedAt
          ? t('sync.lastSynced', { time: new Date(status.lastSyncedAt).toLocaleTimeString() })
          : t('sync.upToDate'),
        live ? t('sync.liveHint') : null,
      ]
        .filter(Boolean)
        .join(' · ')}
      aria-label={live ? `${t('sync.synced')} · ${t('sync.live')}` : t('sync.synced')}
    >
      <CheckCircle2 size={14} />
      <span className="hidden sm:inline">{t('sync.synced')}</span>
      {live && (
        <span className="relative flex h-2 w-2" aria-hidden="true" data-testid="live-dot">
          <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 animate-ping" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
        </span>
      )}
    </button>
  );
}
