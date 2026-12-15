import React, { useEffect, useState } from 'react';
import {
  Smartphone,
  Tablet,
  Monitor,
  Wifi,
  WifiOff,
  Plus,
  Trash2,
  Edit2,
  ShieldCheck,
  Server,
  RefreshCw,
  CheckCircle2,
  HardDrive,
  Download,
  AlertTriangle,
  Loader2,
} from 'lucide-react';
import { api } from '../../lib/api';
import { subscribeSyncStatus, runSync, retryFailedSyncItems, type SyncStatus } from '../../lib/sync';
import { useAuth } from '../../lib/auth';
import { useT } from '../../lib/i18n';
import { PairingModal } from '../../components/PairingModal';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';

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

export default function ConnectionCenter() {
  const { store } = useAuth();
  const t = useT();
  const confirm = useConfirm();
  const toast = useToast();

  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [hubError, setHubError] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<DeviceItem | null>(null);
  const [editName, setEditName] = useState('');
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [discoveryInfo, setDiscoveryInfo] = useState<any>(null);

  useEffect(() => subscribeSyncStatus(setSyncStatus), []);

  const fetchDevices = async () => {
    setLoading(true);
    setHubError(null);
    try {
      const [devList, disc] = await Promise.all([
        api.get<DeviceItem[]>('/devices'),
        api.get<any>('/discovery/info').catch(() => null),
      ]);
      setDevices(Array.isArray(devList) ? devList : []);
      setDiscoveryInfo(disc);
    } catch (err: any) {
      setHubError(err?.message || 'Could not reach Store Hub');
      toast.error(err?.message || 'Could not load devices');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDevices();
  }, []);

  const handleRevoke = async (device: DeviceItem) => {
    const ok = await confirm({
      title: `Revoke ${device.device_name}?`,
      message: 'This device will be immediately disconnected from the store and will not be able to process sales.',
      confirmLabel: 'Revoke Access',
      destructive: true,
    });
    if (!ok) return;

    try {
      await api.del(`/devices/${device.id}`);
      toast.success(`${device.device_name} has been disconnected.`);
      fetchDevices();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to revoke device');
    }
  };

  const handleSaveRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDevice || !editName.trim()) return;

    try {
      await api.patch(`/devices/${editingDevice.id}`, { device_name: editName.trim() });
      toast.success('Device name updated');
      setEditingDevice(null);
      fetchDevices();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to rename device');
    }
  };

  const getDeviceIcon = (type: string) => {
    switch (type) {
      case 'tablet':
        return <Tablet size={20} className="text-royal-500" />;
      case 'phone':
        return <Smartphone size={20} className="text-royal-500" />;
      default:
        return <Monitor size={20} className="text-royal-500" />;
    }
  };

  const formatLastSeen = (iso: string | null | undefined) => {
    if (!iso) return 'Never seen';
    const ts = new Date(iso).getTime();
    if (!Number.isFinite(ts)) return 'Unknown';
    const ms = Date.now() - ts;
    if (ms < 60000) return 'Active now';
    if (ms < 3600000) return `${Math.floor(ms / 60000)}m ago`;
    if (ms < 86400000) return `${Math.floor(ms / 3600000)}h ago`;
    return new Date(iso).toLocaleDateString();
  };

  const hubOnline = !hubError && (syncStatus?.online ?? true);

  return (
    <div className="space-y-6 animate-fade-in max-w-5xl">
      {/* Top Banner */}
      <div className="glass-panel p-6 rounded-3xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className={`w-2.5 h-2.5 rounded-full ${hubOnline ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'}`} />
            <span
              className={`text-xs font-semibold uppercase tracking-wider ${
                hubOnline ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {hubOnline ? 'Store Hub Active' : 'Store Hub Offline'}
            </span>
          </div>
          <h1 className="text-2xl font-bold text-ink-900 dark:text-ink-50">{store?.name || 'Magida Store'}</h1>
          <p className="text-xs text-ink-500 mt-1">
            {hubError
              ? hubError
              : 'Local retail network is operating. Connected devices can sync and process sales.'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            onClick={() => setPairingOpen(true)}
            className="btn-primary py-2.5 px-4 text-xs font-semibold rounded-xl flex items-center gap-2 shadow-royal-glow"
          >
            <Plus size={16} /> Connect Device
          </button>
          <button
            onClick={fetchDevices}
            disabled={loading}
            className="btn-secondary py-2.5 px-3 text-xs rounded-xl flex items-center gap-1.5"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Sync Queue Health Banner when items are pending, retrying, or failed */}
      {syncStatus && (syncStatus.pendingCount > 0 || syncStatus.failedCount > 0 || syncStatus.authRequired) && (
        <div className="card p-4 rounded-2xl border-amber-300/60 bg-amber-50/70 dark:bg-amber-950/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs space-y-0.5">
              <div className="font-bold text-ink-900 dark:text-ink-50">
                Local Sync Queue: {syncStatus.pendingCount} pending · {syncStatus.failedCount} failed
              </div>
              {syncStatus.lastError && <p className="text-ink-600 dark:text-ink-300">{syncStatus.lastError}</p>}
            </div>
          </div>
          <div className="flex gap-2 shrink-0">
            {syncStatus.failedCount > 0 ? (
              <button
                onClick={() => retryFailedSyncItems()}
                className="btn-primary !py-2 !px-3.5 text-xs"
              >
                <RefreshCw size={13} /> Retry Failed
              </button>
            ) : (
              <button
                onClick={() => runSync({ force: true })}
                className="btn-secondary !py-2 !px-3.5 text-xs"
              >
                <RefreshCw size={13} /> Sync Now
              </button>
            )}
          </div>
        </div>
      )}

      {/* Network Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="card p-5 rounded-2xl flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-royal-100 dark:bg-royal-950/60 text-royal-600 dark:text-royal-400 flex items-center justify-center shrink-0">
            <Smartphone size={24} />
          </div>
          <div>
            <div className="text-2xl font-bold text-ink-900 dark:text-ink-50">
              {devices.filter((d) => d.status === 'active').length}
            </div>
            <div className="text-xs font-medium text-ink-500">Connected Tills</div>
          </div>
        </div>

        <div className="card p-5 rounded-2xl flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <CheckCircle2 size={24} />
          </div>
          <div>
            <div className="text-base font-bold text-ink-900 dark:text-ink-50">100% Ready</div>
            <div className="text-xs font-medium text-ink-500">Zero-Internet Mode</div>
          </div>
        </div>

        <div className="card p-5 rounded-2xl flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <ShieldCheck size={24} />
          </div>
          <div>
            <div className="text-base font-bold text-ink-900 dark:text-ink-50">Encrypted</div>
            <div className="text-xs font-medium text-ink-500">Single-Use QR Pairing</div>
          </div>
        </div>
      </div>

      {/* Connected Devices Table */}
      <div className="card rounded-3xl overflow-hidden shadow-sm">
        <div className="px-6 py-4 border-b border-ink-100 dark:border-ink-800 flex items-center justify-between">
          <h2 className="text-base font-bold text-ink-900 dark:text-ink-50">Connected Devices</h2>
          <span className="text-xs text-ink-400 font-medium">{devices.length} registered</span>
        </div>

        {loading && devices.length === 0 ? (
          <div className="p-12 flex justify-center">
            <Loader2 size={28} className="animate-spin text-royal-600" />
          </div>
        ) : devices.length === 0 ? (
          <div className="p-12 text-center">
            <Smartphone size={36} className="mx-auto text-ink-300 mb-2" />
            <h3 className="text-sm font-semibold text-ink-700 dark:text-ink-200">No external devices connected yet</h3>
            <p className="text-xs text-ink-400 mt-1 max-w-sm mx-auto">
              Tap "Connect Device" to generate a pairing QR code for cashier phones and tablets.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-ink-100 dark:divide-ink-800">
            {devices.map((device) => {
              const isRevoked = device.status === 'revoked';
              return (
                <div
                  key={device.id}
                  className={`px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                    isRevoked ? 'opacity-50 bg-ink-50/50 dark:bg-ink-900/30' : 'hover:bg-ink-50/70 dark:hover:bg-ink-900/40'
                  }`}
                >
                  <div className="flex items-center gap-3.5">
                    <div className="w-10 h-10 rounded-xl bg-ink-100 dark:bg-ink-800/80 flex items-center justify-center shrink-0">
                      {getDeviceIcon(device.device_type)}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-ink-900 dark:text-ink-50">{device.device_name}</span>
                        {isRevoked && (
                          <span className="text-[10px] uppercase font-bold text-danger bg-danger/10 px-2 py-0.5 rounded">
                            Revoked
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-ink-400 flex items-center gap-2 mt-0.5">
                        <span className="capitalize">{device.device_type}</span>
                        <span>•</span>
                        <span>{formatLastSeen(device.last_seen_at)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-end sm:self-center">
                    <button
                      onClick={() => {
                        setEditingDevice(device);
                        setEditName(device.device_name);
                      }}
                      className="p-2 text-ink-400 hover:text-ink-700 dark:hover:text-ink-200 rounded-lg transition-colors"
                      title="Rename"
                    >
                      <Edit2 size={16} />
                    </button>
                    {!isRevoked && (
                      <button
                        onClick={() => handleRevoke(device)}
                        className="p-2 text-ink-400 hover:text-danger rounded-lg transition-colors"
                        title="Revoke access"
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Advanced Diagnostics Section */}
      <div className="card p-6 rounded-3xl">
        <button
          onClick={() => setShowDiagnostics((prev) => !prev)}
          className="flex items-center justify-between w-full text-left"
        >
          <div className="flex items-center gap-2.5">
            <Server size={18} className="text-ink-400" />
            <span className="text-sm font-bold text-ink-800 dark:text-ink-200">Advanced Network Diagnostics</span>
          </div>
          <span className="text-xs text-ink-400">{showDiagnostics ? 'Hide' : 'Show Details'}</span>
        </button>

        {showDiagnostics && (
          <div className="mt-4 pt-4 border-t border-ink-100 dark:border-ink-800 space-y-3 text-xs text-ink-600 dark:text-ink-300 font-mono">
            <div>
              <span className="font-semibold text-ink-400">Local Network Addresses:</span>
              <ul className="list-disc pl-5 mt-1 space-y-0.5 text-royal-600 dark:text-royal-400">
                {discoveryInfo?.urls?.map((u: string) => (
                  <li key={u}>{u}</li>
                )) || <li>http://localhost:4000</li>}
              </ul>
            </div>
            <div>
              <span className="font-semibold text-ink-400">Store ID:</span> {store?.id || 1}
            </div>
            <div>
              <span className="font-semibold text-ink-400">Discovery Beacon:</span> Active (UDP port 4001)
            </div>
          </div>
        )}
      </div>

      {/* Rename Modal */}
      {editingDevice && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-surface-card dark:bg-ink-950 border border-ink-200 dark:border-ink-800 rounded-2xl p-6 w-full max-w-sm">
            <h3 className="text-base font-bold text-ink-900 dark:text-ink-50 mb-3">Rename Device</h3>
            <form onSubmit={handleSaveRename} className="space-y-4">
              <input
                type="text"
                autoFocus
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="input"
              />
              <div className="flex gap-2">
                <button type="button" onClick={() => setEditingDevice(null)} className="btn-secondary flex-1 py-2">
                  Cancel
                </button>
                <button type="submit" className="btn-primary flex-1 py-2">
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Pairing QR Modal */}
      <PairingModal
        isOpen={pairingOpen}
        onClose={() => setPairingOpen(false)}
        onDevicePaired={() => {
          fetchDevices();
          toast.success('New till connected!');
        }}
      />
    </div>
  );
}
