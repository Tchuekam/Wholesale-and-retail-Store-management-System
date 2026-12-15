import React, { useCallback, useEffect, useState } from 'react';
import {
  Megaphone, Sparkles, ArrowRight, Plus, Trash2, Eye, MousePointerClick,
} from 'lucide-react';
import { ccApi } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { BroadcastItem, StoreSummary } from '../types';
import { EmptyState, SectionCard, SkeletonPage, useToast } from '../components/Ui';

export function BroadcastsPage({ refreshTick }: { refreshTick: number }) {
  const { push } = useToast();
  const [broadcasts, setBroadcasts] = useState<BroadcastItem[]>([]);
  const [stores, setStores] = useState<StoreSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  const [form, setForm] = useState({
    title: '',
    message: '',
    badge: 'Announcement',
    target_platform: 'all' as 'all' | 'web' | 'mobile',
    target_store_id: '' as string,
    cta_label: '',
    cta_url: '',
  });

  const load = useCallback(async () => {
    try {
      const [bRes, sRes] = await Promise.all([
        ccApi.listBroadcasts(),
        stores.length === 0 ? ccApi.listStores({ limit: 200 }) : Promise.resolve(null),
      ]);
      setBroadcasts(bRes.broadcasts);
      if (sRes) setStores(sRes.stores);
    } catch (err: any) {
      push(err?.message || 'Failed to load broadcasts', 'error');
    } finally {
      setLoading(false);
    }
  }, [push, stores.length]);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      await ccApi.createBroadcast({
        title: form.title,
        message: form.message,
        badge: form.badge || 'Announcement',
        target_platform: form.target_platform,
        target_store_id: form.target_store_id ? Number(form.target_store_id) : null,
        cta_label: form.cta_label.trim() || null,
        cta_url: form.cta_url.trim() || null,
      });
      push('Broadcast published to Web & Mobile apps', 'success');
      setForm({
        title: '',
        message: '',
        badge: 'Announcement',
        target_platform: 'all',
        target_store_id: '',
        cta_label: '',
        cta_url: '',
      });
      load();
    } catch (err: any) {
      push(err?.message || 'Publish failed', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function toggleActive(b: BroadcastItem) {
    try {
      await ccApi.updateBroadcast(b.id, { is_active: !b.is_active });
      push(b.is_active ? 'Broadcast paused' : 'Broadcast resumed', 'success');
      load();
    } catch (err: any) {
      push(err?.message || 'Failed to update', 'error');
    }
  }

  async function handleDelete(id: number) {
    try {
      await ccApi.deleteBroadcast(id);
      push('Broadcast deleted', 'success');
      load();
    } catch (err: any) {
      push(err?.message || 'Delete failed', 'error');
    }
  }

  if (loading && broadcasts.length === 0) return <SkeletonPage />;

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h1 className="page-title">In-App Broadcasts</h1>
        <p className="meta-label mt-0.5">
          Push targeted banners directly to Magida Web &amp; Mobile dashboards in real time
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        {/* Composer */}
        <SectionCard title="Compose Announcement" icon={<Plus size={17} className="text-stone-400" />}>
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">Badge Label</label>
                <input
                  value={form.badge}
                  onChange={(e) => setForm({ ...form, badge: e.target.value })}
                  placeholder="Update / Offer"
                  className="input"
                />
              </div>
              <div>
                <label className="label">Target Platform</label>
                <select
                  value={form.target_platform}
                  onChange={(e) => setForm({ ...form, target_platform: e.target.value as any })}
                  className="input"
                >
                  <option value="all">All (Web + Mobile)</option>
                  <option value="web">Web Browsers Only</option>
                  <option value="mobile">Android APK Only</option>
                </select>
              </div>
            </div>

            <div>
              <label className="label">Target Store (Optional)</label>
              <select
                value={form.target_store_id}
                onChange={(e) => setForm({ ...form, target_store_id: e.target.value })}
                className="input"
              >
                <option value="">Every Registered Store</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="label">Title *</label>
              <input
                required
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="Magida v1.6.0 is live!"
                className="input"
              />
            </div>

            <div>
              <label className="label">Message *</label>
              <textarea
                required
                rows={3}
                value={form.message}
                onChange={(e) => setForm({ ...form, message: e.target.value })}
                placeholder="Write a clear message for store owners and managers..."
                className="input min-h-[84px] py-2.5"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">CTA Button Label</label>
                <input
                  value={form.cta_label}
                  onChange={(e) => setForm({ ...form, cta_label: e.target.value })}
                  placeholder="Learn More"
                  className="input"
                />
              </div>
              <div>
                <label className="label">CTA URL</label>
                <input
                  value={form.cta_url}
                  onChange={(e) => setForm({ ...form, cta_url: e.target.value })}
                  placeholder="https://..."
                  className="input font-mono text-xs"
                />
              </div>
            </div>

            <button type="submit" disabled={creating} className="btn-primary w-full">
              <Megaphone size={14} />
              <span>{creating ? 'Publishing...' : 'Publish Broadcast'}</span>
            </button>
          </form>
        </SectionCard>

        {/* Live Magida PromoBanner Preview */}
        <SectionCard title="Live Banner Preview (Magida UI)" icon={<Sparkles size={17} className="text-amber-500" />}>
          <div className="space-y-4">
            <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-amber-500/10 via-amber-400/5 to-transparent border border-amber-300/40 dark:border-amber-700/40 p-5">
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-2xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-sm mt-0.5">
                  <Megaphone size={18} strokeWidth={2.2} />
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border border-amber-300/60">
                      <Sparkles size={10} /> {form.badge || 'Announcement'}
                    </span>
                    <h3 className="font-display font-bold text-sm sm:text-base text-ink-900 dark:text-ink-50">
                      {form.title || 'Your headline appears here'}
                    </h3>
                  </div>
                  <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed">
                    {form.message || 'Your message body appears right inside the Magida store admin dashboard.'}
                  </p>
                  {form.cta_label && (
                    <div className="pt-2">
                      <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-xs font-semibold">
                        <span>{form.cta_label}</span>
                        <ArrowRight size={13} />
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="inset-well text-xs text-stone-500 space-y-1">
              <div className="font-semibold text-ink-900 dark:text-ink-50">Delivery Behavior</div>
              <p>
                Broadcasts are delivered automatically on every Web &amp; Mobile heartbeat and cached locally in IndexedDB for offline visibility.
              </p>
            </div>
          </div>
        </SectionCard>
      </div>

      {/* Active & Past Campaigns */}
      <SectionCard title={`Published Campaigns (${broadcasts.length})`} icon={<Megaphone size={17} className="text-stone-400" />}>
        {broadcasts.length === 0 ? (
          <EmptyState icon={Megaphone} title="No broadcasts yet" body="Publish your first announcement above." />
        ) : (
          <div className="space-y-2.5">
            {broadcasts.map((b) => (
              <div key={b.id} className="inset-well p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={b.is_active ? 'badge-success' : 'badge-neutral'}>
                      {b.is_active ? 'Active' : 'Paused'}
                    </span>
                    <span className="badge-info uppercase">{b.target_platform}</span>
                    <span className="badge-neutral">
                      {b.target_store_name || 'All Stores'}
                    </span>
                    <span className="font-display font-bold text-sm text-ink-900 dark:text-ink-50">
                      {b.title}
                    </span>
                  </div>
                  <p className="text-xs text-stone-500">{b.message}</p>
                  <div className="text-[11px] text-stone-400 flex items-center gap-3">
                    <span className="inline-flex items-center gap-1">
                      <Eye size={11} /> {b.impressions_count} views
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MousePointerClick size={11} /> {b.clicks_count} clicks
                    </span>
                    <span>Expires {formatDateTime(b.expires_at)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => toggleActive(b)}
                    className="btn-ghost py-1.5 px-3 min-h-[34px] text-[11px]"
                  >
                    {b.is_active ? 'Pause' : 'Resume'}
                  </button>
                  <button
                    onClick={() => handleDelete(b.id)}
                    className="btn-icon w-8 h-8 text-stone-400 hover:text-rose-600"
                    title="Delete broadcast"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
