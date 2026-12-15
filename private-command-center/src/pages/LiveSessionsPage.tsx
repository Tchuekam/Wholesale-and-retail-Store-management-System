import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity, Smartphone, Globe, Monitor, Ban, CheckCircle2, Trash2, Search, Wifi, ShieldOff,
} from 'lucide-react';
import { ccApi } from '../lib/api';
import { timeAgo } from '../lib/format';
import type { ClientSession, FleetDevice, StoreSummary } from '../types';
import {
  EmptyState, Modal, PlatformBadge, SectionCard, SkeletonPage, StatCard, StatusBadge, useToast,
} from '../components/Ui';

export function LiveSessionsPage({
  refreshTick,
  onOpenStore,
}: {
  refreshTick: number;
  onOpenStore: (storeId: number) => void;
}) {
  const { push } = useToast();
  const [clients, setClients] = useState<ClientSession[]>([]);
  const [devices, setDevices] = useState<FleetDevice[]>([]);
  const [stores, setStores] = useState<StoreSummary[]>([]);
  const [platform, setPlatform] = useState('');
  const [status, setStatus] = useState('');
  const [storeId, setStoreId] = useState<number | ''>('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const [blockTarget, setBlockTarget] = useState<ClientSession | null>(null);
  const [blockReason, setBlockReason] = useState('');

  const load = useCallback(async () => {
    try {
      const [cRes, sRes] = await Promise.all([
        ccApi.listClients({ platform, status, store_id: storeId, search }),
        stores.length === 0 ? ccApi.listStores({ limit: 200 }) : Promise.resolve(null),
      ]);
      setClients(cRes.clients);
      setDevices(cRes.devices);
      if (sRes) setStores(sRes.stores);
    } catch (err: any) {
      push(err?.message || 'Failed to load live sessions', 'error');
    } finally {
      setLoading(false);
    }
  }, [platform, status, storeId, search, push, stores.length]);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  async function handleBlockSubmit(client: ClientSession, block: boolean, reason?: string) {
    try {
      await ccApi.setClientBlock(client.install_id, block, reason);
      push(block ? 'Client device blocked' : 'Client device unblocked', 'success');
      setBlockTarget(null);
      setBlockReason('');
      load();
    } catch (err: any) {
      push(err?.message || 'Failed to update client', 'error');
    }
  }

  async function handleDeleteClient(installId: string) {
    try {
      await ccApi.deleteClient(installId);
      push('Session removed', 'success');
      load();
    } catch (err: any) {
      push(err?.message || 'Delete failed', 'error');
    }
  }

  async function handleToggleDevice(d: FleetDevice) {
    const next = d.status === 'active' ? 'revoked' : 'active';
    try {
      await ccApi.updateDevice(d.id, { status: next });
      push(`Till "${d.device_name}" ${next}`, 'success');
      load();
    } catch (err: any) {
      push(err?.message || 'Device update failed', 'error');
    }
  }

  if (loading && clients.length === 0 && devices.length === 0) return <SkeletonPage />;

  const onlineNow = clients.filter((c) => c.live_status === 'online').length;
  const mobileOnline = clients.filter((c) => c.live_status === 'online' && c.platform === 'android_native').length;
  const webOnline = clients.filter(
    (c) => c.live_status === 'online' && (c.platform === 'desktop_web' || c.platform === 'mobile_web')
  ).length;
  const blockedCount =
    clients.filter((c) => c.blocked).length + devices.filter((d) => d.status === 'revoked').length;

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h1 className="page-title">Live Web &amp; Mobile Monitor</h1>
        <p className="meta-label mt-0.5">
          Real-time heartbeat tracking for every browser tab, mobile PWA, Android APK, and paired counter till
        </p>
      </div>

      {/* Live KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <StatCard icon={Wifi} label="Online Right Now" value={onlineNow} hint={`${clients.length} total installations`} badgeTone="success" badge="Live 5m" />
        <StatCard icon={Smartphone} label="Android App Active" value={mobileOnline} hint="Native Capacitor APK" />
        <StatCard icon={Globe} label="Web App Active" value={webOnline} hint="Desktop & Mobile browsers" />
        <StatCard
          icon={ShieldOff}
          label="Blocked / Revoked"
          value={blockedCount}
          hint={`${devices.length} paired tills`}
          badgeTone={blockedCount > 0 ? 'danger' : 'neutral'}
        />
      </div>

      {/* Filters */}
      <div className="card p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search user, store, install ID, IP, or current screen..."
              className="pill-search"
            />
          </div>
          <select
            value={storeId}
            onChange={(e) => setStoreId(e.target.value ? Number(e.target.value) : '')}
            className="input w-auto min-w-[180px] py-1.5 min-h-[40px] text-xs"
          >
            <option value="">All Stores</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {([
            ['', 'All Platforms'],
            ['android_native', 'Android APK'],
            ['mobile_web', 'Mobile Web'],
            ['desktop_web', 'Desktop Web'],
          ] as const).map(([val, label]) => (
            <button key={label} onClick={() => setPlatform(val)} className={platform === val ? 'chip-on' : 'chip-off'}>
              {label}
            </button>
          ))}
          <span className="mx-1 text-stone-300 dark:text-stone-700">|</span>
          {([
            ['', 'Any Status'],
            ['online', 'Online'],
            ['recent', 'Recent (24h)'],
            ['blocked', 'Blocked'],
          ] as const).map(([val, label]) => (
            <button key={label} onClick={() => setStatus(val)} className={status === val ? 'chip-on' : 'chip-off'}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Live Web & Mobile Clients */}
      <SectionCard title={`Web & Mobile Client Sessions (${clients.length})`} icon={<Activity size={17} className="text-stone-400" />}>
        {clients.length === 0 ? (
          <EmptyState
            icon={Monitor}
            title="No client sessions match"
            body="Clients report in automatically within seconds of opening Magida on Web or Mobile."
          />
        ) : (
          <div className="space-y-2.5">
            {clients.map((c) => (
              <div key={c.install_id} className="inset-well p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <PlatformBadge platform={c.platform} />
                    <StatusBadge status={c.live_status} />
                    <span className="font-display font-bold text-sm text-ink-900 dark:text-ink-50">
                      {c.user_name || 'Guest / Signed Out'}
                    </span>
                    {c.user_role && <span className="badge-neutral capitalize">{c.user_role}</span>}
                    {c.store_id && (
                      <button
                        onClick={() => onOpenStore(c.store_id!)}
                        className="text-xs font-semibold text-stone-600 dark:text-stone-300 hover:underline"
                      >
                        · {c.store_name || `Store #${c.store_id}`}
                      </button>
                    )}
                  </div>

                  <div className="text-xs text-stone-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-mono">{c.current_screen || '/'}</span>
                    <span>v{c.app_version || '?'}</span>
                    <span>IP: {c.ip_address || '—'}</span>
                    {c.screen_resolution && <span>{c.screen_resolution}</span>}
                    <span>Health: {c.health_score}%</span>
                    {c.pending_sync_count > 0 && (
                      <span className="badge-warning">{c.pending_sync_count} pending sync</span>
                    )}
                    {c.error_count_24h > 0 && (
                      <span className="badge-danger">{c.error_count_24h} errors (24h)</span>
                    )}
                  </div>

                  <div className="text-[11px] font-mono text-stone-400 truncate">
                    Install: {c.install_id} · Seen {timeAgo(c.last_seen_at)}
                  </div>

                  {c.blocked && c.blocked_reason && (
                    <div className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                      Block reason: {c.blocked_reason}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {c.blocked ? (
                    <button
                      onClick={() => handleBlockSubmit(c, false)}
                      className="btn-success py-1.5 px-3 min-h-[34px] text-[11px]"
                    >
                      <CheckCircle2 size={13} />
                      <span>Unblock</span>
                    </button>
                  ) : (
                    <button
                      onClick={() => setBlockTarget(c)}
                      className="btn-danger py-1.5 px-3 min-h-[34px] text-[11px]"
                    >
                      <Ban size={13} />
                      <span>Block Device</span>
                    </button>
                  )}

                  <button
                    onClick={() => handleDeleteClient(c.install_id)}
                    className="btn-icon w-8 h-8 text-stone-400 hover:text-rose-600"
                    title="Remove session record"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      {/* Paired Hardware Tills */}
      <SectionCard title={`Paired Counter Tills (${devices.length})`} icon={<Smartphone size={17} className="text-stone-400" />}>
        {devices.length === 0 ? (
          <EmptyState icon={Smartphone} title="No paired tills" />
        ) : (
          <div className="space-y-2">
            {devices.map((d) => (
              <div key={d.id} className="inset-well p-3.5 flex items-center justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold">{d.device_name}</span>
                    <StatusBadge status={d.live_status} />
                    <span className="badge-neutral uppercase">{d.device_type}</span>
                    {d.store_id && (
                      <button
                        onClick={() => onOpenStore(d.store_id)}
                        className="text-xs font-semibold text-stone-500 hover:underline"
                      >
                        {d.store_name || `Store #${d.store_id}`}
                      </button>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-stone-400 mt-0.5">
                    {d.device_id} · IP: {d.ip_address || '—'} · Seen {timeAgo(d.last_seen_at)}
                  </div>
                </div>

                <button
                  onClick={() => handleToggleDevice(d)}
                  className={`py-1.5 px-3 min-h-[34px] text-[11px] ${
                    d.status === 'active' ? 'btn-danger' : 'btn-success'
                  }`}
                >
                  {d.status === 'active' ? 'Revoke Till' : 'Reactivate'}
                </button>
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      {/* Block Client Modal */}
      <Modal
        open={Boolean(blockTarget)}
        onClose={() => setBlockTarget(null)}
        title="Block Web / Mobile Device"
        subtitle="Blocked devices are locked out of the UI and rejected by the API on their next request."
      >
        <div className="space-y-4">
          <div>
            <label className="label">Reason displayed on the blocked device</label>
            <input
              value={blockReason}
              onChange={(e) => setBlockReason(e.target.value)}
              placeholder="e.g. Unauthorized device or lost tablet"
              className="input"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button onClick={() => setBlockTarget(null)} className="btn-ghost">Cancel</button>
            <button
              onClick={() => blockTarget && handleBlockSubmit(blockTarget, true, blockReason)}
              className="btn-danger"
            >
              Block Device
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
