import React from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { Store, LogOut, ShoppingCart, Receipt, Settings as SettingsIcon } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { SyncIndicator } from '../../components/SyncIndicator';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { CanvasField, GlassBar } from '../../components/ui/Surface';
import { subscribeSyncStatus, type SyncStatus } from '../../lib/sync';
import { useT } from '../../lib/i18n';

const TABS = [
  { to: '/pos', end: true, icon: ShoppingCart, labelKey: 'nav.sell' },
  { to: '/pos/my-sales', end: false, icon: Receipt, labelKey: 'nav.mySales' },
  { to: '/pos/settings', end: false, icon: SettingsIcon, labelKey: 'settings.title' },
] as const;

export default function POSLayout() {
  const { user, store, logout } = useAuth();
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

  return (
    // dvh (not vh) so the layout tracks the phone's collapsing browser chrome
    // instead of hiding the checkout button behind it.
    <CanvasField className="h-dvh flex flex-col overflow-hidden">
      {/* Frosted chrome #1. The gradient canvas behind it is what makes the
          blur read as glass rather than as flat grey. */}
      <GlassBar className="shrink-0 pt-safe px-3 sm:px-4 border-x-0 border-t-0 border-b border-royal-100/60">
        <div className="flex items-center justify-between gap-2 py-2.5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-royal-500 to-royal-700 flex items-center justify-center shrink-0">
              <Store className="text-white" size={20} />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-[15px] leading-tight text-ink-900 truncate">
                {store?.name || t('nav.pointOfSale')}
              </div>
              <div className="text-[11px] leading-tight text-ink-400 truncate">{user?.name}</div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <SyncIndicator />
            <button onClick={handleLogout} className="btn-icon" title={t('common.signOut')} aria-label={t('common.signOut')}>
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </GlassBar>

      {/* Scroll owner. The nav below is in normal flow, not fixed, so the till
          never has to guess how much bottom padding clears it. */}
      <main className="flex-1 min-h-0 min-w-0">
        <Outlet />
      </main>

      {/* Frosted chrome #2. Bottom-anchored because a cashier works the till
          one-handed — both destinations must sit under the thumb. */}
      <GlassBar
        aria-label={t('nav.pointOfSale')}
        role="navigation"
        className="shrink-0 border-x-0 border-b-0 border-t border-royal-100/60 px-3 pt-2 pb-safe"
      >
        <div className="max-w-md mx-auto flex items-center gap-2">
          {TABS.map(({ to, end, icon: Icon, labelKey }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex-1 flex items-center justify-center gap-2 min-h-[52px] px-3 rounded-2xl
                 text-sm font-semibold transition-all duration-150 active:scale-[0.97] ${
                   isActive ? 'bg-royal-600 text-white' : 'text-ink-500 hover:bg-white/70 hover:text-ink-900'
                 }`
              }
            >
              {({ isActive }) => (
                <>
                  <Icon size={20} strokeWidth={isActive ? 2.4 : 2} />
                  <span className="truncate">{t(labelKey)}</span>
                </>
              )}
            </NavLink>
          ))}
        </div>
      </GlassBar>
    </CanvasField>
  );
}
