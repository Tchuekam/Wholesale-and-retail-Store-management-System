import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard, Store, Users, Activity, Sliders, Megaphone, Bug, ScrollText,
  LogOut, RefreshCw, Menu, X, Moon, Sun, Radio, MoreHorizontal, ShieldAlert,
} from 'lucide-react';
import type { AdminIdentity, PageId, ServerDiagnostics } from '../types';

interface NavDef {
  id: PageId;
  label: string;
  shortLabel: string;
  icon: typeof LayoutDashboard;
  group: 'monitoring' | 'data' | 'control';
  primary: boolean;
}

const NAV_GROUPS: { id: NavDef['group']; label: string }[] = [
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'data', label: 'Data & Access' },
  { id: 'control', label: 'Platform Control' },
];

const NAV_ITEMS: NavDef[] = [
  { id: 'overview', label: 'Overview', shortLabel: 'Overview', icon: LayoutDashboard, group: 'monitoring', primary: true },
  { id: 'sessions', label: 'Live Web & Mobile', shortLabel: 'Live', icon: Activity, group: 'monitoring', primary: true },
  { id: 'stores', label: 'Registered Stores', shortLabel: 'Stores', icon: Store, group: 'data', primary: true },
  { id: 'users', label: 'All Users', shortLabel: 'Users', icon: Users, group: 'data', primary: true },
  { id: 'remote', label: 'Remote Control', shortLabel: 'Control', icon: Sliders, group: 'control', primary: false },
  { id: 'broadcasts', label: 'Broadcasts', shortLabel: 'Ads', icon: Megaphone, group: 'control', primary: false },
  { id: 'health', label: 'Errors & Downloads', shortLabel: 'Health', icon: Bug, group: 'control', primary: false },
  { id: 'audit', label: 'Audit & System', shortLabel: 'Audit', icon: ScrollText, group: 'control', primary: false },
];

export function Layout({
  activePage,
  onNavigate,
  admin,
  server,
  hubUrl,
  maintenanceMode,
  autoRefresh,
  onToggleAutoRefresh,
  refreshing,
  onRefresh,
  onSignOut,
  darkMode,
  onToggleDarkMode,
  children,
}: {
  activePage: PageId;
  onNavigate: (page: PageId) => void;
  admin: AdminIdentity;
  server: ServerDiagnostics | null;
  hubUrl: string;
  maintenanceMode: boolean;
  autoRefresh: boolean;
  onToggleAutoRefresh: () => void;
  refreshing: boolean;
  onRefresh: () => void;
  onSignOut: () => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  children: React.ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const primaryItems = NAV_ITEMS.filter((i) => i.primary);
  const isSecondaryActive = NAV_ITEMS.some((i) => !i.primary && i.id === activePage);
  const initial = admin.name?.trim().charAt(0).toUpperCase() || 'M';
  const currentTitle = NAV_ITEMS.find((i) => i.id === activePage)?.label || 'Overview';

  function renderNavList(mobile = false) {
    return (
      <nav className="flex-1 overflow-y-auto px-3 space-y-4 text-xs font-medium">
        {NAV_GROUPS.map((group) => {
          const items = NAV_ITEMS.filter((i) => i.group === group.id);
          return (
            <div key={group.id} className="space-y-0.5">
              <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-stone-400 dark:text-stone-500">
                {group.label}
              </div>
              {items.map((item) => {
                const isActive = activePage === item.id;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onNavigate(item.id);
                      if (mobile) setMobileOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl transition duration-150 text-left ${
                      isActive
                        ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 font-semibold shadow-sm'
                        : 'text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800/60 hover:text-stone-900 dark:hover:text-stone-200'
                    }`}
                  >
                    <Icon size={16} strokeWidth={isActive ? 2.3 : 1.8} className="shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>
    );
  }

  function renderSidebarFooter() {
    return (
      <div className="p-3.5 m-3 inset-well space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shrink-0 flex items-center justify-center font-display font-bold text-xs">
              {initial}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate leading-tight">
                {admin.name}
              </div>
              <div className="text-[10px] text-stone-400 truncate">{admin.email}</div>
            </div>
          </div>
          <button
            onClick={onSignOut}
            title="Sign out"
            className="p-1.5 rounded-full hover:bg-rose-50 dark:hover:bg-rose-950/50 text-stone-400 hover:text-rose-600 transition shrink-0"
          >
            <LogOut size={14} />
          </button>
        </div>

        <div className="pt-2 border-t border-stone-200/50 dark:border-stone-800/60 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onToggleDarkMode}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-stone-900 border border-stone-200/70 dark:border-stone-800 text-[11px] font-semibold text-stone-600 dark:text-stone-300 hover:bg-stone-50 dark:hover:bg-stone-800 transition"
          >
            {darkMode ? <Sun size={12} /> : <Moon size={12} />}
            <span>{darkMode ? 'Light' : 'Dark'}</span>
          </button>

          {server && (
            <span className="text-[10px] font-mono text-stone-400 truncate">
              v{server.version}
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="md:flex min-h-screen bg-canvas dark:bg-stone-950 text-ink-900 dark:text-ink-50">
      {/* Desktop Sticky Sidebar */}
      <aside className="hidden md:flex md:w-64 md:flex-col shrink-0 md:sticky md:top-0 md:h-dvh z-20 bg-white/80 dark:bg-stone-900/80 backdrop-blur-xl border-r border-stone-200/70 dark:border-stone-800">
        <div className="flex items-center gap-3 px-5 py-6">
          <div className="w-11 h-11 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0 shadow-sm">
            <Radio size={21} strokeWidth={2.2} />
          </div>
          <div className="min-w-0">
            <div className="font-display font-bold text-base leading-tight text-ink-900 dark:text-ink-50 truncate">
              MAGIDA
            </div>
            <div className="text-[11px] text-stone-400 font-medium truncate mt-0.5">
              Platform Command Center
            </div>
          </div>
        </div>

        {renderNavList(false)}
        {renderSidebarFooter()}
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex" role="dialog" aria-modal="true">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-sm animate-fade-in"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative w-[84%] max-w-xs bg-white dark:bg-stone-900 h-dvh shadow-2xl flex flex-col z-10 border-r border-stone-200/70 dark:border-stone-800 animate-slide-right">
            <div className="flex items-center justify-between px-5 py-4 border-b border-stone-200/50 dark:border-stone-800">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0">
                  <Radio size={18} />
                </div>
                <div className="min-w-0">
                  <div className="font-display font-bold text-sm truncate">MAGIDA</div>
                  <div className="text-[10px] text-stone-400 truncate">Command Center</div>
                </div>
              </div>
              <button
                onClick={() => setMobileOpen(false)}
                className="w-8 h-8 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-500 flex items-center justify-center"
              >
                <X size={16} />
              </button>
            </div>
            <div className="py-3 flex-1 overflow-y-auto flex flex-col">{renderNavList(true)}</div>
            {renderSidebarFooter()}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 bg-canvas/80 dark:bg-stone-950/80 backdrop-blur-md px-4 sm:px-6 py-3 border-b border-stone-200/50 dark:border-stone-800/50">
          <div className="flex items-center justify-between gap-3 max-w-7xl mx-auto">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                className="md:hidden w-9 h-9 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-800 text-stone-700 dark:text-stone-300 flex items-center justify-center shrink-0"
              >
                <Menu size={18} />
              </button>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-stone-400 uppercase tracking-wider truncate">
                  {currentTitle}
                </div>
                <div className="text-[10px] font-mono text-stone-400 truncate hidden sm:block">
                  {hubUrl}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {maintenanceMode && (
                <button
                  onClick={() => onNavigate('remote')}
                  className="badge-warning cursor-pointer"
                >
                  <ShieldAlert size={11} />
                  <span>Maintenance ON</span>
                </button>
              )}

              {server && (
                <span
                  className={`hidden sm:inline-flex ${
                    server.database.status === 'connected' ? 'badge-success' : 'badge-danger'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      server.database.status === 'connected' ? 'bg-emerald-500' : 'bg-rose-500'
                    }`}
                  />
                  DB {server.database.latencyMs}ms
                </span>
              )}

              <button
                type="button"
                onClick={onToggleAutoRefresh}
                className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11px] font-semibold transition ${
                  autoRefresh
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200/70 dark:border-emerald-800/50'
                    : 'bg-white dark:bg-stone-900 text-stone-500 border-stone-200/80 dark:border-stone-800'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    autoRefresh ? 'bg-emerald-500 animate-pulse' : 'bg-stone-400'
                  }`}
                />
                <span>Live 15s</span>
              </button>

              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-800 text-stone-700 dark:text-stone-300 text-xs font-semibold hover:bg-stone-50 dark:hover:bg-stone-800 transition active:scale-95"
              >
                <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
                <span className="hidden xs:inline">Refresh</span>
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 md:p-8 min-w-0 pb-28 md:pb-8 max-w-7xl w-full mx-auto">
          {children}
        </main>

        {/* Mobile Floating Bottom Pill Dock */}
        <div className="md:hidden fixed bottom-4 left-1/2 -translate-x-1/2 z-30 w-[94%] max-w-sm">
          <div className="glass-dock flex items-center justify-between px-2 py-1.5">
            {primaryItems.map((item) => {
              const Icon = item.icon;
              const isActive = activePage === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`flex flex-col items-center justify-center gap-0.5 min-w-[54px] h-11 rounded-full transition-all duration-200 active:scale-95 ${
                    isActive
                      ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm'
                      : 'text-stone-500 hover:text-stone-900 dark:hover:text-stone-100'
                  }`}
                >
                  <Icon size={17} strokeWidth={isActive ? 2.4 : 1.8} />
                  <span className="text-[9px] font-semibold leading-none">{item.shortLabel}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className={`flex flex-col items-center justify-center gap-0.5 min-w-[54px] h-11 rounded-full transition-all duration-200 active:scale-95 ${
                isSecondaryActive || mobileOpen
                  ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm'
                  : 'text-stone-500 hover:text-stone-900 dark:hover:text-stone-100'
              }`}
            >
              <MoreHorizontal size={17} />
              <span className="text-[9px] font-semibold leading-none">More</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
