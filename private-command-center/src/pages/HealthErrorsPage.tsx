import React, { useCallback, useEffect, useState } from 'react';
import { Bug, Download, CheckCircle2, Search, Smartphone } from 'lucide-react';
import { ccApi } from '../lib/api';
import { formatNumber, timeAgo } from '../lib/format';
import type { DownloadsResponse, ErrorsResponse, StoreSummary } from '../types';
import {
  EmptyState, MiniBarMatrix, PlatformBadge, SectionCard, SkeletonPage, StatCard, useToast,
} from '../components/Ui';

export function HealthErrorsPage({ refreshTick }: { refreshTick: number }) {
  const { push } = useToast();
  const [days, setDays] = useState(7);
  const [storeId, setStoreId] = useState<number | ''>('');
  const [platform, setPlatform] = useState('');
  const [search, setSearch] = useState('');

  const [errorsData, setErrorsData] = useState<ErrorsResponse | null>(null);
  const [downloadsData, setDownloadsData] = useState<DownloadsResponse | null>(null);
  const [stores, setStores] = useState<StoreSummary[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [errRes, dlRes, stRes] = await Promise.all([
        ccApi.getErrors({ days, store_id: storeId, platform, search }),
        ccApi.getDownloads(days === 7 ? 30 : days),
        stores.length === 0 ? ccApi.listStores({ limit: 200 }) : Promise.resolve(null),
      ]);
      setErrorsData(errRes);
      setDownloadsData(dlRes);
      if (stRes) setStores(stRes.stores);
    } catch (err: any) {
      push(err?.message || 'Failed to load telemetry', 'error');
    } finally {
      setLoading(false);
    }
  }, [days, storeId, platform, search, push, stores.length]);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  if (loading && !errorsData) return <SkeletonPage />;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Errors &amp; APK Downloads</h1>
          <p className="meta-label mt-0.5">
            Live crash &amp; exception telemetry across all Web &amp; Mobile clients plus Android APK distribution
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          {[7, 30, 90].map((d) => (
            <button key={d} onClick={() => setDays(d)} className={days === d ? 'chip-on' : 'chip-off'}>
              {d}d
            </button>
          ))}
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <StatCard
          icon={Bug}
          label={`Errors (${days}d)`}
          value={formatNumber(errorsData?.total_errors)}
          badge={errorsData && errorsData.total_errors > 20 ? 'Attention' : 'Low'}
          badgeTone={errorsData && errorsData.total_errors > 20 ? 'danger' : 'success'}
        />
        <StatCard
          icon={Smartphone}
          label="Unique Error Fingerprints"
          value={formatNumber(errorsData?.top_errors.length)}
          hint="Deduplicated groups"
        />
        <StatCard
          icon={Download}
          label={`APK Downloads (${downloadsData?.period_days || 30}d)`}
          value={formatNumber(downloadsData?.total_downloads)}
          hint="Tracked via /api/downloads"
        />
        <StatCard
          icon={CheckCircle2}
          label="Top Download Version"
          value={downloadsData?.by_version[0]?.version ? `v${downloadsData.by_version[0].version}` : '—'}
          hint={downloadsData?.by_version[0] ? `${downloadsData.by_version[0].count} downloads` : 'No downloads yet'}
        />
      </div>

      {/* Error Filters */}
      <div className="card p-4 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by error message, type, or screen..."
            className="pill-search"
          />
        </div>
        <select
          value={storeId}
          onChange={(e) => setStoreId(e.target.value ? Number(e.target.value) : '')}
          className="input w-auto min-w-[160px] py-1.5 min-h-[40px] text-xs"
        >
          <option value="">All Stores</option>
          {stores.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <select
          value={platform}
          onChange={(e) => setPlatform(e.target.value)}
          className="input w-auto py-1.5 min-h-[40px] text-xs"
        >
          <option value="">All Platforms</option>
          <option value="android_native">Android APK</option>
          <option value="mobile_web">Mobile Web</option>
          <option value="desktop_web">Desktop Web</option>
        </select>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        {/* Top Grouped Errors */}
        <SectionCard title="Top Error Fingerprints" icon={<Bug size={17} className="text-rose-500" />}>
          {!errorsData || errorsData.top_errors.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="Zero errors recorded" body="All Web & Mobile clients are running cleanly." />
          ) : (
            <div className="space-y-2.5">
              {errorsData.top_errors.map((err, i) => (
                <div key={`${err.fingerprint}-${i}`} className="inset-well p-3.5 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="badge-danger font-mono">{err.error_type}</span>
                      <span className="text-[11px] text-stone-400">{err.affected_stores} store(s)</span>
                    </div>
                    <div className="text-xs font-medium text-ink-900 dark:text-ink-50 mt-1 break-words">
                      {err.error_message}
                    </div>
                    <div className="text-[11px] text-stone-400 mt-1">Last seen {timeAgo(err.last_seen)}</div>
                  </div>
                  <span className="badge-danger shrink-0">×{err.occurrences}</span>
                </div>
              ))}
            </div>
          )}
        </SectionCard>

        {/* Recent Error Events Feed */}
        <SectionCard title="Live Error Event Stream" icon={<Bug size={17} className="text-stone-400" />}>
          {!errorsData || errorsData.recent_errors.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="No recent error events" />
          ) : (
            <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
              {errorsData.recent_errors.map((ev) => (
                <div key={ev.id} className="inset-well p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {ev.platform && <PlatformBadge platform={ev.platform} />}
                      <span className="text-xs font-mono font-semibold text-rose-600">{ev.error_type}</span>
                    </div>
                    <span className="text-[10px] text-stone-400">{timeAgo(ev.created_at)}</span>
                  </div>
                  <div className="text-xs text-ink-900 dark:text-ink-50 break-words">{ev.error_message}</div>
                  <div className="text-[10px] text-stone-400 font-mono">
                    {ev.store_name || 'Unassigned'} · {ev.screen || '/'} · v{ev.app_version || '?'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </div>

      {/* Downloads Analytics */}
      <SectionCard title="Android APK & App Download Analytics" icon={<Download size={17} className="text-stone-400" />}>
        {!downloadsData || downloadsData.total_downloads === 0 ? (
          <EmptyState icon={Download} title="No downloads recorded yet" />
        ) : (
          <div className="space-y-4">
            {downloadsData.by_day.length > 0 && (
              <div className="inset-well p-4">
                <div className="text-[11px] font-semibold text-stone-400 mb-2">Daily Downloads</div>
                <MiniBarMatrix
                  heightClass="h-16"
                  items={downloadsData.by_day.map((d) => ({
                    key: d.date,
                    value: d.count,
                    tooltip: `${d.date}: ${d.count} downloads`,
                  }))}
                />
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="inset-well p-4 space-y-2">
                <div className="text-xs font-bold">By Version</div>
                {downloadsData.by_version.map((r) => (
                  <div key={r.version} className="flex justify-between text-xs">
                    <span className="font-mono text-stone-500">v{r.version}</span>
                    <span className="font-bold">{r.count}</span>
                  </div>
                ))}
              </div>
              <div className="inset-well p-4 space-y-2">
                <div className="text-xs font-bold">By Platform</div>
                {downloadsData.by_platform.map((r) => (
                  <div key={r.platform} className="flex justify-between text-xs">
                    <span className="capitalize text-stone-500">{r.platform}</span>
                    <span className="font-bold">{r.count}</span>
                  </div>
                ))}
              </div>
              <div className="inset-well p-4 space-y-2">
                <div className="text-xs font-bold">By Source</div>
                {downloadsData.by_source.map((r) => (
                  <div key={r.source} className="flex justify-between text-xs">
                    <span className="text-stone-500">{r.source}</span>
                    <span className="font-bold">{r.count}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
