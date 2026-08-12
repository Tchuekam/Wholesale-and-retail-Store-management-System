import React, { useEffect, useState } from 'react';
import { CloudOff, CloudUpload, RefreshCw, CheckCircle2 } from 'lucide-react';
import { subscribeSyncStatus, runSync, type SyncStatus } from '../lib/sync';
import { useT } from '../lib/i18n';

/**
 * One pill that always answers "is my work safe?" without explaining sync.
 * Offline and pending are both reassuring states, not errors — the seller only
 * ever needs to know that nothing has been lost.
 */
export function SyncIndicator() {
  const t = useT();
  const [status, setStatus] = useState<SyncStatus | null>(null);

  useEffect(() => subscribeSyncStatus(setStatus), []);

  if (!status) return null;

  // Below the xs breakpoint the label is hidden and this becomes an icon-only
  // control, so it carries its own hit area and an aria-label rather than
  // relying on a title a phone will never show.
  const base =
    'flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold ' +
    'min-h-[44px] min-w-[44px] whitespace-nowrap';

  if (!status.online) {
    return (
      <button
        onClick={() => runSync()}
        className={`${base} bg-ink/[0.06] text-ink/60`}
        title={t('sync.offlineHint')}
        aria-label={t('sync.offline')}
      >
        <CloudOff size={14} />
        <span className="hidden xs:inline">{t('sync.offline')}</span>
        {status.pendingCount > 0 && (
          <span className="bg-ink/60 text-white rounded-full px-1.5 min-w-[18px] text-center text-[10px] tabular-nums">
            {status.pendingCount}
          </span>
        )}
      </button>
    );
  }

  if (status.syncing) {
    return (
      <div className={`${base} bg-amber-400/15 text-amber-600`} role="status" aria-label={t('sync.syncing')}>
        <RefreshCw size={14} className="animate-spin" />
        <span className="hidden xs:inline">{t('sync.syncing')}</span>
      </div>
    );
  }

  if (status.pendingCount > 0) {
    return (
      <button
        onClick={() => runSync()}
        className={`${base} bg-amber-400/15 text-amber-600`}
        title={t('sync.pendingHint')}
        aria-label={t('sync.pending')}
      >
        <CloudUpload size={14} />
        <span className="tabular-nums">{status.pendingCount}</span>
        <span className="hidden xs:inline">{t('sync.pending')}</span>
      </button>
    );
  }

  return (
    <button
      onClick={() => runSync()}
      className={`${base} bg-royal-100 text-royal-600`}
      title={
        status.lastSyncedAt
          ? t('sync.lastSynced', { time: new Date(status.lastSyncedAt).toLocaleTimeString() })
          : t('sync.upToDate')
      }
      aria-label={t('sync.synced')}
    >
      <CheckCircle2 size={14} />
      <span className="hidden xs:inline">{t('sync.synced')}</span>
    </button>
  );
}
