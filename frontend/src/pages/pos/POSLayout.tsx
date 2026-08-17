import React from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Store, LogOut, ShoppingCart, Receipt, Settings as SettingsIcon, LayoutDashboard } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { SyncIndicator } from '../../components/SyncIndicator';
import { LanguageToggle } from '../../components/LanguageCard';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { CanvasField } from '../../components/ui/Surface';
import { subscribeSyncStatus, type SyncStatus } from '../../lib/sync';
import { useT } from '../../lib/i18n';

const TABS = [
  { to: '/pos', end: true, icon: ShoppingCart, labelKey: 'nav.sell' },
  { to: '/pos/my-sales', end: false, icon: Receipt, labelKey: 'nav.mySales' },
  { to: '/pos/settings', end: false, icon: SettingsIcon, labelKey: 'settings.title' },
] as const;

export default function POSLayout() {
  const { user, store, logout } = useAuth();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const t = useT();
  const [sync, setSync] = React.useState<SyncStatus | null>(null);

  React.useEffect(() => subscribeSyncStatus(setSync), []);

  async function handleLogout() {
    const pending = sync?.pendingCount ?? 0;
    const ok = await confirm({
      title: t('pos.signOutTitle'),
      message: pending
        ? t('pos.signOutPending', { count: pending })
        : t('pos.signOutClean'),
      confirmLabel: t('common.signOut'),
    });
    if (ok) logout();
  }

  const isManagerOrAdmin = user?.role === 'admin' || user?.role === 'manager';

  return (
    <CanvasField className="h-dvh flex flex-col overflow-hidden">
      {/* Top Header Bar */}
      <header className="shrink-0 pt-safe px-3 sm:px-5 py-2.5 bg-white/80 dark:bg-stone-900/80 backdrop-blur-md border-b border-stone-200/70 dark:border-stone-800 z-20">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0 shadow-sm">
              <Store size={20} strokeWidth={2.2} />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-sm leading-tight text-ink-900 dark:text-ink-50 truncate">
                {store?.name || t('nav.pointOfSale')}
              </div>
              <div className="text-[11px] text-stone-400 font-medium truncate mt-0.5">
                {user?.name} · {user?.role}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <SyncIndicator />
            <LanguageToggle />
            {isManagerOrAdmin && (
              <button
                onClick={() => navigate('/admin')}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 text-xs font-semibold hover:bg-stone-200 transition"
              >
                <LayoutDashboard size={13} /> Admin
              </button>
            )}
            <button
              onClick={handleLogout}
              className="w-9 h-9 rounded-full border border-stone-200/80 dark:border-stone-800 bg-white dark:bg-stone-900 text-stone-600 dark:text-stone-300 flex items-center justify-center hover:bg-rose-50 hover:text-rose-600 transition active:scale-95"
              title={t('common.signOut')}
              aria-label={t('common.signOut')}
            >
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace Area */}
      <main className="flex-1 min-h-0 min-w-0">
        <Outlet />
      </main>

      {/* Bottom Navigation Pill Dock */}
      <nav
        aria-label={t('nav.pointOfSale')}
        role="navigation"
        className="shrink-0 bg-white/90 dark:bg-stone-900/90 backdrop-blur-md border-t border-stone-200/70 dark:border-stone-800 px-3 pt-2 pb-safe"
      >
        <div className="max-w-md mx-auto flex items-center gap-2">
          {TABS.map(({ to, end, icon: Icon, labelKey }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex-1 flex items-center justify-center gap-2 min-h-[46px] px-3 rounded-full
                 text-xs font-semibold transition-all duration-150 active:scale-[0.97] ${
                   isActive
                     ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm'
                     : 'text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800 hover:text-stone-900 dark:hover:text-stone-100'
                 }`
              }
            >
              {({ isActive }) => (
                <>
                  <Icon size={17} strokeWidth={isActive ? 2.3 : 1.8} />
                  <span className="truncate">{t(labelKey)}</span>
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>
    </CanvasField>
  );
}
