import React, { useState, useEffect, useCallback } from 'react';
import {
  Monitor, Wifi, WifiOff, AlertTriangle, CheckCircle2, BarChart3,
  Download, Smartphone, Zap, Shield, RefreshCw, Globe, Activity,
  Settings2, ToggleLeft, ToggleRight, Users, TrendingUp, Clock,
  Package, Bug, Signal, Radio, Eye, ChevronRight, Lock, Key, Server
} from 'lucide-react';

interface DeviceRecord {
  id: number;
  device_id: string;
  device_name: string;
  device_type: string;
  app_version: string;
  last_seen_at: string | null;
  created_at: string;
  store_name: string;
  status: 'online' | 'recent' | 'stale' | 'inactive';
}

interface DownloadStats {
  period_days: number;
  total_downloads: number;
  by_version: { version: string; count: number }[];
  by_source: { source: string; count: number }[];
  by_platform: { platform: string; count: number }[];
  by_day: { date: string; count: number }[];
}

interface ErrorSummary {
  period_days: number;
  total_errors: number;
  by_type: { error_type: string; count: number }[];
  top_errors: { fingerprint: string; error_type: string; error_message: string; occurrences: number; last_seen: string }[];
}

type Tab = 'overview' | 'fleet' | 'downloads' | 'errors' | 'settings';

function statusColor(status: string) {
  switch (status) {
    case 'online': return 'bg-emerald-400';
    case 'recent': return 'bg-sky-400';
    case 'stale': return 'bg-amber-400';
    default: return 'bg-slate-500';
  }
}

function statusLabel(status: string) {
  switch (status) {
    case 'online': return 'En ligne';
    case 'recent': return 'Récent (24h)';
    case 'stale': return 'Inactif (7j)';
    default: return 'Hors ligne';
  }
}

function timeAgo(dateStr: string | null): string {
  if (!dateStr) return 'Jamais';
  const diff = Date.now() - new Date(dateStr).getTime();
  if (diff < 60000) return 'À l\'instant';
  if (diff < 3600000) return `Il y a ${Math.floor(diff / 60000)} min`;
  if (diff < 86400000) return `Il y a ${Math.floor(diff / 3600000)}h`;
  return `Il y a ${Math.floor(diff / 86400000)} jours`;
}

function KpiCard({ icon: Icon, label, value, sub, color = 'emerald' }: {
  icon: any;
  label: string;
  value: string | number;
  sub?: string;
  color?: string;
}) {
  const colors: Record<string, string> = {
    emerald: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
    amber: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
    rose: 'bg-rose-500/10 text-rose-400 border-rose-500/20',
    sky: 'bg-sky-500/10 text-sky-400 border-sky-500/20',
    purple: 'bg-purple-500/10 text-purple-400 border-purple-500/20',
  };

  return (
    <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 flex items-center gap-4">
      <div className={`p-3 rounded-xl border ${colors[color] || colors.emerald}`}>
        <Icon size={20} />
      </div>
      <div className="min-w-0">
        <div className="text-xs text-slate-500 font-medium truncate">{label}</div>
        <div className="text-xl font-bold text-white">{value}</div>
        {sub && <div className="text-xs text-slate-500">{sub}</div>}
      </div>
    </div>
  );
}

export default function PrivateCommandCenterApp() {
  const [hubUrl, setHubUrl] = useState(() => (localStorage.getItem('magida_hub_url') || 'http://localhost:4000').replace(/\/+$/, ''));
  const [token, setToken] = useState(() => sessionStorage.getItem('magida_admin_token') || '');
  const [draftHubUrl, setDraftHubUrl] = useState(hubUrl);
  const [draftToken, setDraftToken] = useState(token);
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const [fleet, setFleet] = useState<DeviceRecord[]>([]);
  const [downloadStats, setDownloadStats] = useState<DownloadStats | null>(null);
  const [errorSummary, setErrorSummary] = useState<ErrorSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const loadData = useCallback(async (targetHub = hubUrl, targetToken = token) => {
    const cleanHub = targetHub.trim().replace(/\/+$/, '');
    if (!cleanHub || !/^https?:\/\//i.test(cleanHub)) {
      setAuthError('URL Hub invalide (utilisez http:// ou https://).');
      return;
    }
    setLoading(true);
    setAuthError(null);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (targetToken) {
        headers['Authorization'] = `Bearer ${targetToken}`;
      }

      const [fleetRes, dlRes, errRes] = await Promise.allSettled([
        fetch(`${cleanHub}/api/telemetry/fleet`, { headers }).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
        fetch(`${cleanHub}/api/downloads/stats?days=30`, { headers }).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
        fetch(`${cleanHub}/api/telemetry/errors/summary?days=7`, { headers }).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
      ]);

      let denied = false;
      let unreachable = true;
      if (fleetRes.status === 'fulfilled') {
        setFleet(Array.isArray(fleetRes.value?.fleet) ? fleetRes.value.fleet : []);
        unreachable = false;
      } else if (fleetRes.reason === 401 || fleetRes.reason === 403) {
        denied = true;
        unreachable = false;
      }

      if (dlRes.status === 'fulfilled') {
        setDownloadStats(dlRes.value);
        unreachable = false;
      } else if (dlRes.reason === 401 || dlRes.reason === 403) {
        denied = true;
        unreachable = false;
      }

      if (errRes.status === 'fulfilled') {
        setErrorSummary(errRes.value);
        unreachable = false;
      } else if (errRes.reason === 401 || errRes.reason === 403) {
        denied = true;
        unreachable = false;
      }

      if (denied) {
        setAuthError('Token administrateur requis, invalide ou expiré.');
      } else if (unreachable) {
        setAuthError('Impossible de joindre le serveur Hub.');
      }

      setLastRefresh(new Date());
    } catch {
      setAuthError('Impossible de joindre le serveur Hub.');
    } finally {
      setLoading(false);
    }
  }, [hubUrl, token]);

  const handleSaveAndTest = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanHub = draftHubUrl.trim().replace(/\/+$/, '');
    const cleanToken = draftToken.trim();
    setHubUrl(cleanHub);
    setToken(cleanToken);
    localStorage.setItem('magida_hub_url', cleanHub);
    if (cleanToken) sessionStorage.setItem('magida_admin_token', cleanToken);
    else sessionStorage.removeItem('magida_admin_token');
    void loadData(cleanHub, cleanToken);
  };

  const handleClearToken = () => {
    setToken('');
    setDraftToken('');
    sessionStorage.removeItem('magida_admin_token');
    setFleet([]);
    setDownloadStats(null);
    setErrorSummary(null);
    setAuthError('Session effacée.');
  };

  useEffect(() => {
    if (token) void loadData();
  }, []);

  const onlineCount = fleet.filter((d) => d.status === 'online').length;
  const recentCount = fleet.filter((d) => d.status === 'recent').length;
  const staleCount = fleet.filter((d) => d.status === 'stale' || d.status === 'inactive').length;

  const versionGroups: Record<string, number> = {};
  for (const d of fleet) {
    const v = d.app_version || 'unknown';
    versionGroups[v] = (versionGroups[v] || 0) + 1;
  }
  const topVersion = Object.entries(versionGroups).sort((a, b) => b[1] - a[1])[0]?.[0] || '?';

  const TABS = [
    { id: 'overview' as Tab, label: 'Vue d\'ensemble', icon: BarChart3 },
    { id: 'fleet' as Tab, label: 'Flotte', icon: Monitor },
    { id: 'downloads' as Tab, label: 'Téléchargements', icon: Download },
    { id: 'errors' as Tab, label: 'Erreurs', icon: Bug },
    { id: 'settings' as Tab, label: 'Connexion & Sécurité', icon: Settings2 },
  ];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-4 border-b border-slate-800/80 pb-6">
        <div>
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">
              <Radio size={24} />
            </div>
            <div>
              <h1 className="text-2xl font-black tracking-tight text-white flex items-center gap-2">
                MAGIDA <span className="text-xs font-mono px-2 py-0.5 rounded-full bg-slate-800 text-emerald-400 border border-emerald-500/20 uppercase tracking-widest">Private Fleet Hub</span>
              </h1>
              <p className="text-xs text-slate-400 mt-0.5">
                Portail privé propriétaire · Connecté à: <span className="font-mono text-slate-300">{hubUrl}</span>
                {lastRefresh && ` · Actualisé ${timeAgo(lastRefresh.toISOString())}`}
              </p>
            </div>
          </div>
        </div>
        <button
          onClick={() => void loadData()}
          disabled={loading}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-sm font-medium text-slate-200 transition-all shadow-sm disabled:opacity-50"
        >
          <RefreshCw size={15} className={loading ? 'animate-spin text-emerald-400' : ''} />
          Actualiser
        </button>
      </div>

      {authError && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-sm flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle size={16} />
            <span>{authError} Rendez-vous dans l'onglet <strong>Connexion & Sécurité</strong> pour configurer votre token d'accès.</span>
          </div>
          <button
            onClick={() => setActiveTab('settings')}
            className="px-3 py-1 rounded-lg bg-rose-500/20 text-xs font-bold hover:bg-rose-500/30"
          >
            Configurer
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-2 p-1.5 rounded-2xl bg-slate-900/80 border border-slate-800 w-full overflow-x-auto">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setActiveTab(id)}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all whitespace-nowrap flex-1 justify-center ${
              activeTab === id
                ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-950/50'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Icon size={16} />
            {label}
          </button>
        ))}
      </div>

      {/* Overview */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <KpiCard icon={Monitor} label="Appareils Total" value={fleet.length} sub="dans la flotte" color="emerald" />
            <KpiCard icon={Wifi} label="En Ligne" value={onlineCount} sub="actif maintenant" color="emerald" />
            <KpiCard icon={Clock} label="Récents (24h)" value={recentCount} color="sky" />
            <KpiCard icon={WifiOff} label="Inactifs" value={staleCount} color={staleCount > fleet.length * 0.3 ? 'rose' : 'amber'} />
            <KpiCard icon={Download} label="Téléchargements" value={downloadStats?.total_downloads ?? '—'} sub="30 derniers jours" color="purple" />
            <KpiCard icon={Bug} label="Erreurs Fleet" value={errorSummary?.total_errors ?? '—'} sub="7 derniers jours" color={errorSummary && errorSummary.total_errors > 20 ? 'rose' : 'amber'} />
            <KpiCard icon={Package} label="Version Majoritaire" value={topVersion ? `v${topVersion}` : '—'} color="sky" />
            <KpiCard icon={Activity} label="Santé Système" value="Excellente" sub="Fleet opérationnelle" color="emerald" />
          </div>

          {Object.keys(versionGroups).length > 0 && (
            <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800">
              <h2 className="text-sm font-bold text-white mb-4 flex items-center gap-2">
                <TrendingUp size={16} className="text-emerald-400" />
                Distribution des Versions de la Flotte
              </h2>
              <div className="space-y-3">
                {Object.entries(versionGroups)
                  .sort((a, b) => b[1] - a[1])
                  .map(([v, count]) => {
                    const pct = fleet.length > 0 ? (count / fleet.length) * 100 : 0;
                    return (
                      <div key={v} className="flex items-center gap-3">
                        <span className="text-xs font-mono text-slate-400 w-16">v{v}</span>
                        <div className="flex-1 h-2 rounded-full bg-slate-800">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-emerald-400 transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="text-xs text-slate-400 w-20 text-right">
                          {count} ({pct.toFixed(0)}%)
                        </span>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Fleet */}
      {activeTab === 'fleet' && (
        <div className="rounded-2xl bg-slate-900 border border-slate-800 overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-800 text-xs text-slate-400 uppercase tracking-wider bg-slate-900/50">
                <th className="text-left p-4 font-semibold">Appareil</th>
                <th className="text-left p-4 font-semibold hidden md:table-cell">Magasin</th>
                <th className="text-left p-4 font-semibold">Version</th>
                <th className="text-left p-4 font-semibold">Statut</th>
                <th className="text-left p-4 font-semibold hidden md:table-cell">Dernière Connexion</th>
              </tr>
            </thead>
            <tbody>
              {fleet.map((device) => (
                <tr key={device.id} className="border-b border-slate-800/40 hover:bg-slate-800/30">
                  <td className="p-4">
                    <div className="font-semibold text-white">{device.device_name || 'Appareil Magida'}</div>
                    <div className="text-xs text-slate-500 font-mono">{device.device_id || device.device_type}</div>
                  </td>
                  <td className="p-4 hidden md:table-cell text-slate-300">{device.store_name}</td>
                  <td className="p-4 font-mono text-xs text-emerald-400">v{device.app_version || '?'}</td>
                  <td className="p-4">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-800 border border-slate-700">
                      <span className={`w-2 h-2 rounded-full ${statusColor(device.status)}`} />
                      <span className="text-xs text-slate-300">{statusLabel(device.status)}</span>
                    </span>
                  </td>
                  <td className="p-4 hidden md:table-cell text-xs text-slate-400">{timeAgo(device.last_seen_at)}</td>
                </tr>
              ))}
              {fleet.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-slate-500 text-sm">
                    Aucun appareil enregistré dans la flotte
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Downloads */}
      {activeTab === 'downloads' && (
        downloadStats ? (
          <div className="space-y-6">
            <div className="grid md:grid-cols-2 gap-4">
              <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800">
                <h3 className="text-sm font-bold text-white mb-3">Téléchargements par version</h3>
                <div className="space-y-2">
                  {downloadStats.by_version.map((row) => (
                    <div key={row.version} className="flex items-center justify-between text-sm py-1 border-b border-slate-800/50">
                      <span className="font-mono text-slate-300">v{row.version}</span>
                      <span className="font-bold text-white">{row.count}</span>
                    </div>
                  ))}
                  {downloadStats.by_version.length === 0 && (
                    <p className="text-xs text-slate-500">Aucun téléchargement enregistré sur cette période.</p>
                  )}
                </div>
              </div>
              <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800">
                <h3 className="text-sm font-bold text-white mb-3">Par plateforme</h3>
                <div className="space-y-2">
                  {downloadStats.by_platform.map((row) => (
                    <div key={row.platform} className="flex items-center justify-between text-sm py-1 border-b border-slate-800/50">
                      <span className="text-slate-300 capitalize">{row.platform}</span>
                      <span className="font-bold text-emerald-400">{row.count}</span>
                    </div>
                  ))}
                  {downloadStats.by_platform.length === 0 && (
                    <p className="text-xs text-slate-500">Aucune donnée de plateforme disponible.</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="p-8 rounded-2xl bg-slate-900 border border-slate-800 text-center text-sm text-slate-400">
            Configurez votre token administrateur pour consulter les statistiques de téléchargement.
          </div>
        )
      )}

      {/* Errors */}
      {activeTab === 'errors' && (
        errorSummary ? (
          <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
            <h3 className="text-sm font-bold text-white">Erreurs remontées par la flotte (7j)</h3>
            <div className="space-y-3">
              {errorSummary.top_errors.map((err) => (
                <div key={err.fingerprint} className="p-4 rounded-xl bg-slate-800/40 border border-slate-700/50 flex justify-between gap-4">
                  <div>
                    <div className="text-xs font-mono text-rose-400">{err.error_type}</div>
                    <div className="text-sm text-slate-200 mt-0.5">{err.error_message}</div>
                    <div className="text-xs text-slate-500 mt-1">Dernière: {timeAgo(err.last_seen)}</div>
                  </div>
                  <div className="shrink-0 px-2.5 py-1 rounded-full bg-rose-500/20 text-rose-300 font-bold text-xs self-start">
                    ×{err.occurrences}
                  </div>
                </div>
              ))}
              {errorSummary.top_errors.length === 0 && (
                <div className="py-8 text-center text-slate-500 text-sm">
                  <CheckCircle2 size={24} className="mx-auto mb-2 text-emerald-500" />
                  Aucune erreur enregistrée
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="p-8 rounded-2xl bg-slate-900 border border-slate-800 text-center text-sm text-slate-400">
            Configurez votre token administrateur pour consulter le journal d'erreurs de la flotte.
          </div>
        )
      )}

      {/* Settings / Connection */}
      {activeTab === 'settings' && (
        <form onSubmit={handleSaveAndTest} className="p-6 rounded-2xl bg-slate-900 border border-slate-800 max-w-xl mx-auto space-y-5">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Server size={18} className="text-emerald-400" />
            Paramètres de Connexion Hub
          </h2>
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">URL du Serveur Hub (Backend)</label>
              <input
                value={draftHubUrl}
                onChange={(e) => setDraftHubUrl(e.target.value)}
                placeholder="https://api.magida.com ou http://localhost:4000"
                className="w-full px-4 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Token Administrateur (JWT)</label>
              <input
                type="password"
                value={draftToken}
                onChange={(e) => setDraftToken(e.target.value)}
                placeholder="Collez votre token admin..."
                className="w-full px-4 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white font-mono"
              />
              <p className="text-xs text-slate-500 mt-1">Stocké en mémoire de session (effacé à la fermeture de l'onglet).</p>
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={loading}
                className="flex-1 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm transition-all disabled:opacity-50"
              >
                Tester la Connexion & Enregistrer
              </button>
              {token && (
                <button
                  type="button"
                  onClick={handleClearToken}
                  className="px-4 py-3 rounded-xl bg-slate-800 hover:bg-rose-950/60 border border-slate-700 text-rose-300 font-semibold text-xs transition-all"
                >
                  Effacer
                </button>
              )}
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
