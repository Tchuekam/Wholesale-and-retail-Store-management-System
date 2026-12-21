import React, { useCallback, useEffect, useState } from 'react';
import {
  Smartphone,
  Tablet,
  Monitor,
  Plus,
  Trash2,
  Edit2,
  Server,
  RefreshCw,
  AlertTriangle,
  Loader2,
  ChevronDown,
} from 'lucide-react';
import { api } from '../../lib/api';
import { subscribeSyncStatus, runSync, retryFailedSyncItems, type SyncStatus } from '../../lib/sync';
import { useAuth } from '../../lib/auth';
import { useT, type Translate, type TranslationKey } from '../../lib/i18n';
import { formatDate } from '../../lib/format';
import { PairingModal } from '../../components/PairingModal';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import { PageHeader, EmptyState, Section } from '../../components/ui/Surface';

interface DeviceItem {
  id: number;
  device_id: string;
  device_name: string;
  device_type: 'pos' | 'tablet' | 'phone' | 'desktop';
  status: 'active' | 'revoked';
  ip_address: string | null;
  paired_at: string;
  last_seen_at: string;
}

interface DiscoveryInfo {
  store_id?: number;
  port?: number;
  urls?: string[];
}

/** UDP port the hub's discovery beacon broadcasts on (backend/lib/discovery.js). */
const DISCOVERY_PORT = 4001;

const DEVICE_TYPE_LABEL: Record<DeviceItem['device_type'], TranslationKey> = {
  pos: 'devices.typePos',
  tablet: 'devices.typeTablet',
  phone: 'devices.typePhone',
  desktop: 'devices.typeDesktop',
};

function DeviceIcon({ type }: { type: DeviceItem['device_type'] }) {
  if (type === 'tablet') return <Tablet size={20} className="text-royal-600" />;
  if (type === 'phone') return <Smartphone size={20} className="text-royal-600" />;
  return <Monitor size={20} className="text-royal-600" />;
}

function lastSeenLabel(iso: string | null | undefined, t: Translate): string {
  if (!iso) return t('devices.neverSeen');
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return t('devices.neverSeen');
  const ms = Date.now() - ts;
  if (ms < 60_000) return t('devices.activeNow');
  if (ms < 3_600_000) return t('devices.minutesAgo', { count: Math.floor(ms / 60_000) });
  if (ms < 86_400_000) return t('devices.hoursAgo', { count: Math.floor(ms / 3_600_000) });
  return t('devices.lastSeenOn', { date: formatDate(iso) });
}

export default function ConnectionCenter() {
  const { store } = useAuth();
  const t = useT();
  const confirm = useConfirm();
  const toast = useToast();

  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<DeviceItem | null>(null);
  const [editName, setEditName] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [discovery, setDiscovery] = useState<DiscoveryInfo | null>(null);

  useEffect(() => subscribeSyncStatus(setSyncStatus), []);

  const fetchDevices = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const [list, info] = await Promise.all([
        api.get<DeviceItem[]>('/devices'),
        api.get<DiscoveryInfo>('/discovery/info').catch(() => null),
      ]);
      setDevices(Array.isArray(list) ? list : []);
      setDiscovery(info);
    } catch (err) {
      console.warn('Could not load devices:', err);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDevices();
  }, [fetchDevices]);

  const handleRevoke = async (device: DeviceItem) => {
    const ok = await confirm({
      title: t('devices.revokeTitle', { name: device.device_name }),
      message: t('devices.revokeBody'),
      confirmLabel: t('devices.revokeConfirm'),
      destructive: true,
    });
    if (!ok) return;

    try {
      await api.del(`/devices/${device.id}`);
      toast.success(t('devices.revokedToast', { name: device.device_name }));
      fetchDevices();
    } catch (err) {
      console.warn('Could not revoke device:', err);
      toast.error(t('devices.revokeFailed'));
    }
  };

  const handleSaveRename = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = editName.trim();
    if (!editingDevice || !name || savingName) return;

    setSavingName(true);
    try {
      await api.patch(`/devices/${editingDevice.id}`, { device_name: name });
      toast.success(t('devices.renamed'));
      setEditingDevice(null);
      fetchDevices();
    } catch (err) {
      console.warn('Could not rename device:', err);
      toast.error(t('devices.renameFailed'));
    } finally {
      setSavingName(false);
    }
  };

  const serverReachable = !loadFailed && (syncStatus?.online ?? true);
  const activeCount = devices.filter((d) => d.status === 'active').length;
  const addresses = Array.isArray(discovery?.urls) ? discovery!.urls : [];
  const queueNeedsAttention =
    syncStatus && (syncStatus.pendingCount > 0 || syncStatus.failedCount > 0 || syncStatus.authRequired);

  return (
    <div className="space-y-5 animate-fade-in max-w-5xl">
      <PageHeader
        title={t('nav.devices')}
        actions={
          <>
            <button
              type="button"
              onClick={fetchDevices}
              disabled={loading}
              aria-label={t('common.refresh')}
              title={t('common.refresh')}
              className="btn-secondary !px-3"
            >
              <RefreshCw size={16} className={loading ? 'animate-spin' : undefined} />
            </button>
            <button type="button" onClick={() => setPairingOpen(true)} className="btn-primary">
              <Plus size={16} /> {t('pairing.newDeviceTitle')}
            </button>
          </>
        }
      />

      <div className="card px-4 sm:px-5 py-3.5 flex items-start gap-3">
        <span
          aria-hidden="true"
          className={`mt-1.5 w-2.5 h-2.5 rounded-full shrink-0 ${serverReachable ? 'bg-success' : 'bg-danger'}`}
        />
        <div className="min-w-0">
          <div className={`text-sm font-semibold ${serverReachable ? 'text-ink-900' : 'text-danger'}`}>
            {serverReachable ? t('devices.serverRunning') : t('devices.serverUnreachable')}
          </div>
          <p className="text-xs text-stone-500 mt-0.5">
            {loadFailed ? t('devices.loadFailed') : t('devices.serverRunningHint')}
          </p>
        </div>
      </div>

      {queueNeedsAttention && syncStatus && (
        <div className="card p-4 border-amber-300/60 bg-amber-50/70 dark:bg-amber-950/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs space-y-0.5 min-w-0">
              <div className="font-semibold text-ink-900 dark:text-ink-50">
                {t('devices.syncQueue', { pending: syncStatus.pendingCount, failed: syncStatus.failedCount })}
              </div>
              {syncStatus.lastError && (
                <p className="text-stone-600 dark:text-stone-300 break-words">{syncStatus.lastError}</p>
              )}
            </div>
          </div>
          <div className="flex gap-2 shrink-0">
            {syncStatus.failedCount > 0 ? (
              <button type="button" onClick={() => retryFailedSyncItems()} className="btn-primary">
                <RefreshCw size={14} /> {t('devices.retryFailed')}
              </button>
            ) : (
              <button type="button" onClick={() => runSync({ force: true })} className="btn-secondary">
                <RefreshCw size={14} /> {t('devices.syncNow')}
              </button>
            )}
          </div>
        </div>
      )}

      <Section
        title={t('devices.listTitle')}
        action={
          <span className="text-xs text-stone-500 tabular-nums">
            {activeCount === 0
              ? t('devices.activeNone')
              : activeCount === 1
                ? t('devices.activeOne')
                : t('devices.activeMany', { count: activeCount })}
          </span>
        }
      >
        {loading && devices.length === 0 ? (
          <div className="p-12 flex justify-center" role="status" aria-label={t('common.loading')}>
            <Loader2 size={24} className="animate-spin text-stone-400" />
          </div>
        ) : devices.length === 0 ? (
          <EmptyState
            icon={Smartphone}
            title={t('devices.emptyTitle')}
            body={t('devices.emptyBody', { action: t('pairing.newDeviceTitle') })}
          />
        ) : (
          <ul className="divide-y divide-stone-200/70 dark:divide-stone-800">
            {devices.map((device) => {
              const isRevoked = device.status === 'revoked';
              return (
                <li
                  key={device.id}
                  className={`px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 ${
                    isRevoked ? 'opacity-60' : ''
                  }`}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-stone-100 dark:bg-stone-800 flex items-center justify-center shrink-0">
                      <DeviceIcon type={device.device_type} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-semibold text-ink-900 dark:text-ink-50 truncate">
                          {device.device_name}
                        </span>
                        {isRevoked && <span className="badge-danger shrink-0">{t('devices.revoked')}</span>}
                      </div>
                      <div className="text-xs text-stone-500 mt-0.5">
                        {t(DEVICE_TYPE_LABEL[device.device_type] ?? 'devices.typePos')} ·{' '}
                        {lastSeenLabel(device.last_seen_at, t)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingDevice(device);
                        setEditName(device.device_name);
                      }}
                      className="btn-icon"
                      aria-label={t('devices.rename', { name: device.device_name })}
                      title={t('devices.rename', { name: device.device_name })}
                    >
                      <Edit2 size={16} />
                    </button>
                    {!isRevoked && (
                      <button
                        type="button"
                        onClick={() => handleRevoke(device)}
                        className="btn-icon hover:!text-danger"
                        aria-label={t('devices.revoke', { name: device.device_name })}
                        title={t('devices.revoke', { name: device.device_name })}
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <div className="card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowDetails((prev) => !prev)}
          aria-expanded={showDetails}
          className="flex items-center justify-between w-full text-left px-4 sm:px-5 py-3.5"
        >
          <span className="flex items-center gap-2.5">
            <Server size={16} className="text-stone-400" />
            <span className="section-title">{t('devices.networkDetails')}</span>
          </span>
          <span className="flex items-center gap-1 text-xs text-stone-500">
            {showDetails ? t('devices.hide') : t('devices.show')}
            <ChevronDown size={14} className={`transition-transform ${showDetails ? 'rotate-180' : ''}`} />
          </span>
        </button>

        {showDetails && (
          <dl className="px-4 sm:px-5 pb-4 pt-1 border-t border-stone-200/70 dark:border-stone-800 space-y-3 text-xs">
            <div className="pt-3">
              <dt className="font-semibold text-stone-600 dark:text-stone-300">{t('devices.addresses')}</dt>
              <dd className="mt-1">
                {addresses.length > 0 ? (
                  <>
                    <ul className="space-y-0.5 font-mono text-royal-700 dark:text-royal-300 select-all">
                      {addresses.map((url) => (
                        <li key={url}>{url}</li>
                      ))}
                    </ul>
                    <p className="text-stone-500 mt-1">{t('devices.addressesHint')}</p>
                  </>
                ) : (
                  <p className="text-stone-500">{t('devices.noAddresses')}</p>
                )}
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-stone-600 dark:text-stone-300">{t('devices.storeId')}</dt>
              <dd className="mt-0.5 font-mono">{discovery?.store_id ?? store?.id ?? '—'}</dd>
            </div>
            <div>
              <dt className="font-semibold text-stone-600 dark:text-stone-300">{t('devices.discovery')}</dt>
              <dd className="mt-0.5 font-mono">{t('devices.discoveryValue', { port: DISCOVERY_PORT })}</dd>
            </div>
          </dl>
        )}
      </div>

      {editingDevice && (
        <div className="sheet-backdrop !z-50" onClick={() => !savingName && setEditingDevice(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="rename-device-title"
            className="sheet p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="rename-device-title" className="section-title mb-3">
              {t('devices.renameTitle')}
            </h3>
            <form onSubmit={handleSaveRename} className="space-y-4">
              <div>
                <label htmlFor="device-name" className="label">
                  {t('devices.nameLabel')}
                </label>
                <input
                  id="device-name"
                  type="text"
                  autoFocus
                  maxLength={80}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="input"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEditingDevice(null)}
                  disabled={savingName}
                  className="btn-secondary flex-1"
                >
                  {t('common.cancel')}
                </button>
                <button type="submit" disabled={savingName || !editName.trim()} className="btn-primary flex-1">
                  {savingName && <Loader2 size={14} className="animate-spin" />}
                  {t('common.save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <PairingModal
        isOpen={pairingOpen}
        onClose={() => setPairingOpen(false)}
        onDevicePaired={() => {
          fetchDevices();
          toast.success(t('devices.paired'));
        }}
      />
    </div>
  );
}
