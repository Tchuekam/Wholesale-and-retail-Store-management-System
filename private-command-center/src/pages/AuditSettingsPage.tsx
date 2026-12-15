import React, { useCallback, useEffect, useState } from 'react';
import { ScrollText, Server, Search, Moon, Sun, LogOut, ShieldCheck } from 'lucide-react';
import { ccApi } from '../lib/api';
import { formatDateTime, formatUptime } from '../lib/format';
import type { AuditLogEntry, ServerDiagnostics, StoreSummary } from '../types';
import { EmptyState, PaginationBar, SectionCard, SkeletonPage, useToast } from '../components/Ui';

export function AuditSettingsPage({
  refreshTick,
  server,
  hubUrl,
  darkMode,
  onToggleDarkMode,
  onSignOut,
}: {
  refreshTick: number;
  server: ServerDiagnostics | null;
  hubUrl: string;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onSignOut: () => void;
}) {
  const { push } = useToast();
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [stores, setStores] = useState<StoreSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [scope, setScope] = useState<'all' | 'platform' | 'stores'>('all');
  const [storeId, setStoreId] = useState<number | ''>('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [aRes, sRes] = await Promise.all([
        ccApi.getAuditLogs({ scope, store_id: storeId, search, page, limit: 50 }),
        stores.length === 0 ? ccApi.listStores({ limit: 200 }) : Promise.resolve(null),
      ]);
      setLogs(aRes.logs);
      setTotal(aRes.total);
      if (sRes) setStores(sRes.stores);
    } catch (err: any) {
      push(err?.message || 'Failed to load audit logs', 'error');
    } finally {
      setLoading(false);
    }
  }, [scope, storeId, search, page, push, stores.length]);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  if (loading && logs.length === 0) return <SkeletonPage />;

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h1 className="page-title">Audit Trail &amp; System</h1>
        <p className="meta-label mt-0.5">
          Unified security &amp; activity timeline across the Platform Command Center and every store
        </p>
      </div>

      {/* Server Diagnostics & Preferences */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <SectionCard title="Hub Server Diagnostics" icon={<Server size={17} className="text-stone-400" />} className="lg:col-span-2">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="inset-well p-3">
              <div className="text-[10px] text-stone-400">Version</div>
              <div className="font-mono font-bold text-xs mt-0.5">
                {server ? `v${server.version} (#${server.commit})` : '—'}
              </div>
            </div>
            <div className="inset-well p-3">
              <div className="text-[10px] text-stone-400">Database</div>
              <div className="font-mono font-bold text-xs mt-0.5">
                {server ? `${server.database.status} (${server.database.latencyMs}ms)` : '—'}
              </div>
            </div>
            <div className="inset-well p-3">
              <div className="text-[10px] text-stone-400">Uptime</div>
              <div className="font-mono font-bold text-xs mt-0.5">
                {server ? formatUptime(server.uptime_seconds) : '—'}
              </div>
            </div>
            <div className="inset-well p-3">
              <div className="text-[10px] text-stone-400">Environment</div>
              <div className="font-mono font-bold text-xs mt-0.5 uppercase">
                {server?.environment || '—'}
              </div>
            </div>
          </div>
          <div className="mt-3 text-[11px] font-mono text-stone-400 truncate">
            Connected Hub: {hubUrl}
          </div>
        </SectionCard>

        <SectionCard title="Workspace & Session" icon={<ShieldCheck size={17} className="text-stone-400" />}>
          <div className="space-y-3">
            <button onClick={onToggleDarkMode} className="btn-secondary w-full justify-between">
              <span>Appearance Theme</span>
              <span className="inline-flex items-center gap-1.5 font-bold">
                {darkMode ? <Moon size={14} /> : <Sun size={14} />}
                {darkMode ? 'Dark' : 'Light (Alabaster)'}
              </span>
            </button>
            <button onClick={onSignOut} className="btn-danger w-full">
              <LogOut size={14} />
              <span>Sign Out Command Center</span>
            </button>
          </div>
        </SectionCard>
      </div>

      {/* Unified Audit Logs */}
      <SectionCard
        title={`Unified Audit Timeline (${total})`}
        icon={<ScrollText size={17} className="text-stone-400" />}
      >
        <div className="flex flex-col sm:flex-row gap-3 mb-4">
          <div className="relative flex-1">
            <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400" />
            <input
              value={search}
              onChange={(e) => {
                setPage(1);
                setSearch(e.target.value);
              }}
              placeholder="Search action, actor, store, target..."
              className="pill-search"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ['all', 'All'],
              ['platform', 'Platform'],
              ['stores', 'Stores'],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                onClick={() => {
                  setPage(1);
                  setScope(val);
                }}
                className={scope === val ? 'chip-on' : 'chip-off'}
              >
                {label}
              </button>
            ))}

            <select
              value={storeId}
              onChange={(e) => {
                setPage(1);
                setStoreId(e.target.value ? Number(e.target.value) : '');
              }}
              className="input w-auto py-1.5 min-h-[34px] text-xs"
            >
              <option value="">All Stores</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
        </div>

        {logs.length === 0 ? (
          <EmptyState icon={ScrollText} title="No audit events found" />
        ) : (
          <div className="space-y-2">
            {logs.map((log, idx) => (
              <div key={`${log.scope}-${log.id}-${idx}`} className="inset-well p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={log.scope === 'platform' ? 'badge-info' : 'badge-neutral'}>
                      {log.scope}
                    </span>
                    <span className="font-mono text-xs font-bold text-ink-900 dark:text-ink-50">
                      {log.action}
                    </span>
                    {log.target_id && (
                      <span className="text-[11px] font-mono text-stone-400">
                        [{log.target_type || 'target'}:{log.target_id}]
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-stone-500">
                    Actor: <span className="font-semibold">{log.actor}</span>
                    {log.store_name ? ` · Store: ${log.store_name}` : ''}
                    {log.ip_address ? ` · IP: ${log.ip_address}` : ''}
                  </div>
                </div>
                <span className="text-[11px] text-stone-400 shrink-0">{formatDateTime(log.created_at)}</span>
              </div>
            ))}
          </div>
        )}

        <PaginationBar page={page} limit={50} total={total} onPageChange={setPage} />
      </SectionCard>
    </div>
  );
}
