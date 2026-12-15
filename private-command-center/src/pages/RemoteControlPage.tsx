import React, { useCallback, useEffect, useState } from 'react';
import {
  Sliders, ShieldAlert, Save, ToggleLeft, ToggleRight, Wrench, Lock, Radio,
} from 'lucide-react';
import { ccApi } from '../lib/api';
import { timeAgo } from '../lib/format';
import type { AppControlData, RemoteConfigData } from '../types';
import { SectionCard, SkeletonPage, useToast } from '../components/Ui';

export function RemoteControlPage({
  refreshTick,
  onMaintenanceChanged,
}: {
  refreshTick: number;
  onMaintenanceChanged?: (on: boolean) => void;
}) {
  const { push } = useToast();
  const [remote, setRemote] = useState<RemoteConfigData | null>(null);
  const [appControl, setAppControl] = useState<AppControlData | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [updatedBy, setUpdatedBy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await ccApi.getConfig();
      setRemote(res.remote_config);
      setAppControl(res.app_control);
      setUpdatedAt(res.updated_at);
      setUpdatedBy(res.updated_by);
      onMaintenanceChanged?.(Boolean(res.remote_config?.maintenance_mode));
    } catch (err: any) {
      push(err?.message || 'Failed to load remote config', 'error');
    } finally {
      setLoading(false);
    }
  }, [push, onMaintenanceChanged]);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  async function handleSave() {
    if (!remote || !appControl) return;
    setSaving(true);
    try {
      const res = await ccApi.updateConfig({ remote_config: remote, app_control: appControl });
      setRemote(res.remote_config);
      setAppControl(res.app_control);
      setUpdatedAt(res.updated_at);
      setUpdatedBy(res.updated_by);
      onMaintenanceChanged?.(Boolean(res.remote_config?.maintenance_mode));
      push('Global remote configuration pushed to fleet', 'success');
    } catch (err: any) {
      push(err?.message || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  }

  if (loading && !remote) return <SkeletonPage />;
  if (!remote || !appControl) return null;

  function toggleAllowedRole(role: string) {
    if (!remote) return;
    const current = remote.maintenance_allowed_roles || ['admin'];
    const next = current.includes(role) ? current.filter((r) => r !== role) : [...current, role];
    setRemote({ ...remote, maintenance_allowed_roles: next });
  }

  function toggleFeature(key: keyof AppControlData['features']) {
    if (!appControl) return;
    setAppControl({
      ...appControl,
      features: {
        ...appControl.features,
        [key]: !appControl.features[key],
      },
    });
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Remote Control &amp; Feature Flags</h1>
          <p className="meta-label mt-0.5">
            Changes apply automatically to all Web &amp; Mobile clients on their next heartbeat
            {updatedAt ? ` · Last updated ${timeAgo(updatedAt)} by ${updatedBy || 'system'}` : ''}
          </p>
        </div>

        <button onClick={handleSave} disabled={saving} className="pill-action self-start sm:self-auto">
          <Save size={14} />
          <span>{saving ? 'Deploying...' : 'Push Changes Live'}</span>
        </button>
      </div>

      {/* Emergency Maintenance Mode */}
      <SectionCard
        title="Emergency Maintenance Mode"
        icon={<Wrench size={17} className="text-amber-500" />}
        action={
          <button
            type="button"
            onClick={() => setRemote({ ...remote, maintenance_mode: !remote.maintenance_mode })}
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-bold transition ${
              remote.maintenance_mode
                ? 'bg-rose-600 text-white shadow-sm'
                : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300'
            }`}
          >
            {remote.maintenance_mode ? <ToggleRight size={17} /> : <ToggleLeft size={17} />}
            <span>{remote.maintenance_mode ? 'ACTIVE (LOCKED)' : 'OFF'}</span>
          </button>
        }
      >
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="space-y-4">
            <div>
              <label className="label">Maintenance Message Shown to Users</label>
              <textarea
                rows={3}
                value={remote.maintenance_message}
                onChange={(e) => setRemote({ ...remote, maintenance_message: e.target.value })}
                className="input min-h-[84px] py-2.5"
              />
            </div>

            <div>
              <label className="label">Allowed Roles During Maintenance</label>
              <div className="flex flex-wrap gap-2">
                {['admin', 'manager', 'seller'].map((r) => {
                  const active = (remote.maintenance_allowed_roles || []).includes(r);
                  return (
                    <button
                      key={r}
                      type="button"
                      onClick={() => toggleAllowedRole(r)}
                      className={active ? 'chip-on capitalize' : 'chip-off capitalize'}
                    >
                      {r}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Live Preview */}
          <div className="inset-well p-5 flex flex-col justify-center items-center text-center space-y-2">
            <div className="w-11 h-11 rounded-2xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200/70 text-amber-600 flex items-center justify-center">
              <ShieldAlert size={20} />
            </div>
            <div className="font-display font-bold text-sm">
              {remote.maintenance_mode ? 'Maintenance Screen Active' : 'Maintenance Screen Preview'}
            </div>
            <p className="text-xs text-stone-500 max-w-xs">{remote.maintenance_message}</p>
          </div>
        </div>
      </SectionCard>

      {/* Feature Kill-Switches & Monetization */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <SectionCard title="Global Feature Switches" icon={<Sliders size={17} className="text-stone-400" />}>
          <div className="space-y-2.5">
            {([
              ['ai_copilot', 'AI Intelligence Copilot', 'Enable Magida Brain & Copilot predictions'],
              ['multi_till_sync', 'Multi-Till LAN & Cloud Sync', 'Allow satellite devices to sync'],
              ['cloud_backup', 'Cloud Backup & Restore', 'Allow store backup downloads'],
              ['visual_counter', 'AI Visual Counter', 'Camera product recognition at counter'],
              ['loyalty', 'Customer Loyalty Program', 'Points earn & redemption'],
              ['unlimited_products', 'Unlimited Products Catalog', 'Disable catalog cap'],
              ['unlimited_sales', 'Unlimited Sales Volume', 'Disable daily sale cap'],
            ] as const).map(([key, title, desc]) => {
              const on = appControl.features[key];
              return (
                <div key={key} className="inset-well p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-bold">{title}</div>
                    <div className="text-[11px] text-stone-400">{desc}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleFeature(key)}
                    className={`px-3 py-1 rounded-full text-[11px] font-bold transition shrink-0 ${
                      on ? 'badge-success' : 'badge-danger'
                    }`}
                  >
                    {on ? 'Enabled' : 'Disabled'}
                  </button>
                </div>
              );
            })}

            <div className="inset-well p-3 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold">Kill Copilot Globally (Remote Flag)</div>
                <div className="text-[11px] text-stone-400">Hard override disabling Copilot UI</div>
              </div>
              <button
                type="button"
                onClick={() => setRemote({ ...remote, disable_copilot: !remote.disable_copilot })}
                className={remote.disable_copilot ? 'badge-danger' : 'badge-neutral'}
              >
                {remote.disable_copilot ? 'Killed' : 'Normal'}
              </button>
            </div>
          </div>
        </SectionCard>

        <SectionCard title="Monetization, Paywall & OTA Policy" icon={<Lock size={17} className="text-stone-400" />}>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">App Control Mode</label>
                <select
                  value={appControl.mode}
                  onChange={(e) =>
                    setAppControl({ ...appControl, mode: e.target.value as AppControlData['mode'] })
                  }
                  className="input"
                >
                  <option value="free">Free (All Open)</option>
                  <option value="freemium">Freemium</option>
                  <option value="paid_enforced">Paid Enforced</option>
                </select>
              </div>
              <div>
                <label className="label">Offline Grace Days</label>
                <input
                  type="number"
                  value={appControl.allow_offline_days}
                  onChange={(e) =>
                    setAppControl({ ...appControl, allow_offline_days: Number(e.target.value) || 30 })
                  }
                  className="input"
                />
              </div>
            </div>

            <div>
              <label className="label">Paywall Title</label>
              <input
                value={appControl.paywall_title}
                onChange={(e) => setAppControl({ ...appControl, paywall_title: e.target.value })}
                className="input"
              />
            </div>

            <div>
              <label className="label">Paywall Message</label>
              <input
                value={appControl.paywall_message}
                onChange={(e) => setAppControl({ ...appControl, paywall_message: e.target.value })}
                className="input"
              />
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2 border-t border-stone-200/60 dark:border-stone-800">
              <div>
                <label className="label">OTA Channel</label>
                <select
                  value={remote.web_bundle_channel}
                  onChange={(e) =>
                    setRemote({
                      ...remote,
                      web_bundle_channel: e.target.value as RemoteConfigData['web_bundle_channel'],
                    })
                  }
                  className="input"
                >
                  <option value="production">Production</option>
                  <option value="beta">Beta</option>
                  <option value="staging">Staging</option>
                </select>
              </div>
              <div>
                <label className="label">Min Forced Version</label>
                <input
                  value={remote.force_update_min_version || ''}
                  onChange={(e) =>
                    setRemote({ ...remote, force_update_min_version: e.target.value || null })
                  }
                  placeholder="e.g. 1.6.0 (optional)"
                  className="input font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">Sync Interval (ms)</label>
                <input
                  type="number"
                  value={remote.sync_interval_ms}
                  onChange={(e) => setRemote({ ...remote, sync_interval_ms: Number(e.target.value) || 30000 })}
                  className="input font-mono"
                />
              </div>
              <div>
                <label className="label">Heartbeat Interval (ms)</label>
                <input
                  type="number"
                  value={remote.heartbeat_interval_ms}
                  onChange={(e) =>
                    setRemote({ ...remote, heartbeat_interval_ms: Number(e.target.value) || 60000 })
                  }
                  className="input font-mono"
                />
              </div>
            </div>
          </div>
        </SectionCard>
      </div>

      <div className="flex justify-end">
        <button onClick={handleSave} disabled={saving} className="btn-primary">
          <Radio size={14} />
          <span>{saving ? 'Pushing...' : 'Save & Apply Across Fleet'}</span>
        </button>
      </div>
    </div>
  );
}
