import React, { useCallback, useEffect, useState } from 'react';
import {
  Store, Users, Activity, TrendingUp, ChevronRight, Smartphone, Globe,
  Monitor, Bug, Download, ArrowUpRight, Clock, ShieldAlert,
} from 'lucide-react';
import { ccApi } from '../lib/api';
import { formatMoney, formatNumber, platformLabel, timeAgo } from '../lib/format';
import type { OverviewResponse } from '../types';
import { MiniBarMatrix, SectionCard, SkeletonPage, StatCard, StatusBadge, EmptyState } from '../components/Ui';

export function OverviewPage({
  refreshTick,
  onOpenStore,
  onNavigate,
}: {
  refreshTick: number;
  onOpenStore: (storeId: number) => void;
  onNavigate: (page: 'stores' | 'users' | 'sessions' | 'health' | 'audit') => void;
}) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const res = await ccApi.overview(days);
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load platform overview');
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  if (loading && !data) return <SkeletonPage />;
  if (error && !data) {
    return (
      <div className="card p-8 text-center max-w-md mx-auto mt-8">
        <p className="text-sm text-rose-600 font-semibold mb-3">{error}</p>
        <button onClick={load} className="btn-primary">Retry</button>
      </div>
    );
  }
  if (!data) return null;

  const netEstimated = data.financials.revenue_period - data.financials.expenses_period;
  const totalPlatformClients = data.platform_breakdown.reduce((sum, p) => sum + p.total, 0);

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header + Period Chips */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Platform Overview</h1>
          <p className="meta-label mt-0.5">
            Unified telemetry across all registered stores, Web browsers &amp; Android apps · Updated {timeAgo(data.as_of)}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          {[7, 30, 90].map((d) => (
            <button
              key={d}
              onClick={() => setDays(d)}
              className={days === d ? 'chip-on' : 'chip-off'}
            >
              {d}d
            </button>
          ))}
        </div>
      </div>

      {/* Hero Performance Card (Magida Signature Layout) */}
      <div className="card p-5 sm:p-7">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-3 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-stone-400 uppercase tracking-wider">
                Global Gross Volume ({days}d)
              </span>
              {data.financials.revenue_today > 0 && (
                <span className="badge-success">
                  <ArrowUpRight size={11} />
                  Today: {formatMoney(data.financials.revenue_today)}
                </span>
              )}
              {data.stores.suspended_stores > 0 && (
                <span className="badge-danger">
                  <ShieldAlert size={11} />
                  {data.stores.suspended_stores} suspended
                </span>
              )}
            </div>

            <div>
              <div className="text-3xl sm:text-4xl font-display font-extrabold text-ink-900 dark:text-ink-50 tabular-nums">
                {formatMoney(data.financials.revenue_period)}
              </div>
              <div className="text-xs text-stone-400 font-medium mt-1">
                {formatNumber(data.financials.sales_period)} transactions · Avg ticket{' '}
                {formatMoney(data.financials.avg_order_value)} · All-time{' '}
                <span className="text-stone-700 dark:text-stone-200 font-semibold">
                  {formatMoney(data.financials.revenue_all_time)}
                </span>
              </div>
            </div>

            <div className="pt-1 flex flex-wrap items-center gap-2">
              <button onClick={() => onNavigate('stores')} className="pill-action">
                <span>Explore All Stores</span>
                <ChevronRight size={14} />
              </button>
              <button onClick={() => onNavigate('sessions')} className="btn-ghost rounded-full py-2 min-h-[36px]">
                <span>Monitor Live Users</span>
              </button>
            </div>
          </div>

          {/* Minimalist Micro Bar Matrix */}
          <div className="inset-well p-4 flex flex-col justify-between w-full lg:w-80 h-36 shrink-0">
            <div className="flex items-center justify-between text-[11px] font-semibold text-stone-400">
              <span>Daily Revenue Pulse</span>
              <span className="text-stone-700 dark:text-stone-200 tabular-nums">
                Net est. {formatMoney(netEstimated)}
              </span>
            </div>
            <MiniBarMatrix
              heightClass="h-20 pt-2"
              items={data.daily_series.slice(-24).map((d) => ({
                key: d.date,
                value: d.revenue,
                tooltip: `${d.date}: ${formatMoney(d.revenue)} (${d.sales_count} sales)`,
              }))}
            />
          </div>
        </div>
      </div>

      {/* 4 Headline StatCards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <StatCard
          icon={Store}
          label="Registered Stores"
          value={formatNumber(data.stores.total_stores)}
          hint={`${data.stores.active_stores} active · ${data.stores.configured_stores} setup done`}
          badge={data.stores.suspended_stores > 0 ? `${data.stores.suspended_stores} suspended` : 'All active'}
          badgeTone={data.stores.suspended_stores > 0 ? 'warning' : 'success'}
        />
        <StatCard
          icon={Activity}
          label="Live Web & Mobile"
          value={formatNumber(data.clients.online_now)}
          hint={`${data.clients.active_24h} active 24h · ${data.clients.total_clients} installs`}
          badge={`${data.clients.online_mobile} APK · ${data.clients.online_web} Web`}
          badgeTone="info"
        />
        <StatCard
          icon={Users}
          label="Total Registered Users"
          value={formatNumber(data.users.total_users)}
          hint={`${data.users.active_users} active · ${data.users.disabled_users} disabled`}
        />
        <StatCard
          icon={Bug}
          label="Fleet Errors (7d)"
          value={formatNumber(data.errors_7d)}
          hint={`${formatNumber(data.downloads_period)} APK downloads (${days}d)`}
          badge={data.errors_7d > 25 ? 'Needs review' : 'Healthy'}
          badgeTone={data.errors_7d > 25 ? 'danger' : 'success'}
        />
      </div>

      {/* Platform Split & Version Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <SectionCard
          title="Web & Mobile Distribution"
          icon={<Smartphone size={17} className="text-stone-400" />}
          action={
            <button
              onClick={() => onNavigate('sessions')}
              className="text-xs font-semibold text-stone-500 hover:text-ink-900 dark:hover:text-ink-50"
            >
              View Live Feed
            </button>
          }
        >
          {data.platform_breakdown.length === 0 ? (
            <EmptyState
              icon={Globe}
              title="No client sessions yet"
              body="Sessions appear automatically as users open Magida on Web or Mobile."
            />
          ) : (
            <div className="space-y-3">
              {data.platform_breakdown.map((p) => {
                const pct = totalPlatformClients > 0 ? (p.total / totalPlatformClients) * 100 : 0;
                const Icon =
                  p.platform === 'android_native' ? Smartphone : p.platform === 'mobile_web' ? Globe : Monitor;
                return (
                  <div key={p.platform} className="inset-well p-3.5 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2 font-semibold text-ink-900 dark:text-ink-50">
                        <Icon size={14} className="text-stone-500" />
                        <span>{platformLabel(p.platform)}</span>
                      </div>
                      <div className="flex items-center gap-2 tabular-nums">
                        <span className="badge-success">{p.online_now} online</span>
                        <span className="text-stone-500 font-semibold">{p.total} installs</span>
                      </div>
                    </div>
                    <div className="h-1.5 rounded-full bg-stone-200 dark:bg-stone-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-stone-900 dark:bg-stone-100 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="App Versions & Hardware Tills"
          icon={<Download size={17} className="text-stone-400" />}
          action={
            <span className="badge-neutral">
              {data.devices.online_devices}/{data.devices.active_devices} tills online
            </span>
          }
        >
          {data.version_breakdown.length === 0 ? (
            <EmptyState
              icon={Monitor}
              title="No version telemetry yet"
              body="Version distribution populates as devices check in."
            />
          ) : (
            <div className="space-y-3">
              {data.version_breakdown.map((v) => {
                const pct = totalPlatformClients > 0 ? (v.count / totalPlatformClients) * 100 : 0;
                return (
                  <div key={v.version} className="flex items-center gap-3 text-xs">
                    <span className="font-mono font-semibold text-stone-600 dark:text-stone-300 w-20 truncate">
                      v{v.version}
                    </span>
                    <div className="flex-1 h-2 rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-stone-900 dark:bg-stone-100"
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                    <span className="text-stone-500 font-semibold w-16 text-right tabular-nums">
                      {v.count} ({pct.toFixed(0)}%)
                    </span>
                  </div>
                );
              })}

              <div className="pt-3 border-t border-stone-200/60 dark:border-stone-800 grid grid-cols-3 gap-2 text-center">
                <div className="inset-well p-2.5">
                  <div className="text-[10px] text-stone-400 font-medium">Products</div>
                  <div className="font-display font-bold text-sm tabular-nums">{formatNumber(data.catalog.active_products)}</div>
                </div>
                <div className="inset-well p-2.5">
                  <div className="text-[10px] text-stone-400 font-medium">Customers</div>
                  <div className="font-display font-bold text-sm tabular-nums">{formatNumber(data.catalog.total_customers)}</div>
                </div>
                <div className="inset-well p-2.5">
                  <div className="text-[10px] text-stone-400 font-medium">Paired Tills</div>
                  <div className="font-display font-bold text-sm tabular-nums">{formatNumber(data.devices.total_devices)}</div>
                </div>
              </div>
            </div>
          )}
        </SectionCard>
      </div>

      {/* Top Stores & Recent Platform Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <SectionCard
          title="Top Registered Stores"
          icon={<TrendingUp size={17} className="text-stone-400" />}
          action={
            <button
              onClick={() => onNavigate('stores')}
              className="text-xs font-semibold text-stone-500 hover:text-ink-900 dark:hover:text-ink-50"
            >
              All Stores
            </button>
          }
        >
          {data.top_stores.length === 0 ? (
            <EmptyState icon={Store} title="No stores registered" />
          ) : (
            <div className="space-y-2">
              {data.top_stores.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onOpenStore(s.id)}
                  className="w-full text-left inset-well p-3.5 flex items-center justify-between gap-3 hover:border-stone-300 dark:hover:border-stone-700 transition"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">{s.name}</span>
                      <StatusBadge status={s.status} />
                    </div>
                    <div className="text-[11px] text-stone-400 mt-0.5 flex items-center gap-2">
                      <span>{s.users_count} staff</span>
                      <span>·</span>
                      <span>{s.online_clients} live</span>
                      <span>·</span>
                      <span className="uppercase">{s.plan}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="text-right">
                      <div className="font-display font-extrabold text-xs text-ink-900 dark:text-ink-50 tabular-nums">
                        {formatMoney(s.revenue_period, s.currency)}
                      </div>
                      <div className="text-[10px] text-stone-400">{s.sales_period} sales</div>
                    </div>
                    <ChevronRight size={14} className="text-stone-400" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="Recent Platform Activity"
          icon={<Clock size={17} className="text-stone-400" />}
          action={
            <button
              onClick={() => onNavigate('audit')}
              className="text-xs font-semibold text-stone-500 hover:text-ink-900 dark:hover:text-ink-50"
            >
              Full Audit
            </button>
          }
        >
          {data.recent_activity.length === 0 ? (
            <EmptyState icon={Clock} title="No recent events" />
          ) : (
            <div className="space-y-2">
              {data.recent_activity.slice(0, 8).map((ev, idx) => (
                <div key={`${ev.scope}-${ev.id}-${idx}`} className="inset-well p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className={ev.scope === 'platform' ? 'badge-info' : 'badge-neutral'}>
                        {ev.scope}
                      </span>
                      <span className="text-xs font-semibold text-ink-900 dark:text-ink-50 truncate font-mono">
                        {ev.action}
                      </span>
                    </div>
                    <div className="text-[11px] text-stone-400 truncate mt-0.5">
                      {ev.actor}
                      {ev.store_name ? ` · ${ev.store_name}` : ''}
                    </div>
                  </div>
                  <span className="text-[11px] text-stone-400 shrink-0">{timeAgo(ev.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  );
}
