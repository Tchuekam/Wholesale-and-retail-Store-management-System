import React from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  Store, LogOut, LayoutDashboard, Package, Users, BarChart3, Boxes, ReceiptText, Settings as SettingsIcon,
  Smartphone, HardDrive, Sparkles, ShoppingCart, UsersRound,
} from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { SyncIndicator } from '../../components/SyncIndicator';
import { CanvasField } from '../../components/ui/Surface';
import { useT, type TranslationKey } from '../../lib/i18n';

interface NavItem {
  to: string;
  end: boolean;
  icon: typeof LayoutDashboard;
  labelKey: TranslationKey;
  /** Shown in the phone bottom bar. Everything else lives in "More". */
  primary: boolean;
  adminOnly?: boolean;
}

// `primary` items also appear in the phone bottom bar, which realistically
// holds about six. Copilot earns a slot because asking a question is the
// fastest route to an answer on a phone. Purchasing and Customers stay off it:
// on a phone they are reached from the briefing's own action links
// ("Reorder →", "Review →"), which is where a merchant actually meets them.
const NAV: NavItem[] = [
  { to: '/admin', end: true, icon: LayoutDashboard, labelKey: 'nav.dashboard', primary: true },
  { to: '/admin/copilot', end: false, icon: Sparkles, labelKey: 'nav.copilot', primary: true },
  { to: '/admin/products', end: false, icon: Package, labelKey: 'nav.products', primary: true },
  { to: '/admin/inventory', end: false, icon: Boxes, labelKey: 'nav.inventory', primary: true },
  { to: '/admin/sales', end: false, icon: ReceiptText, labelKey: 'nav.sales', primary: true },
  { to: '/admin/reports', end: false, icon: BarChart3, labelKey: 'nav.reports', primary: true },
  { to: '/admin/purchasing', end: false, icon: ShoppingCart, labelKey: 'nav.purchasing', primary: false },
  { to: '/admin/customers', end: false, icon: UsersRound, labelKey: 'nav.customers', primary: false },
  { to: '/admin/sellers', end: false, icon: Users, labelKey: 'nav.staff', primary: false, adminOnly: true },
  { to: '/admin/connection', end: false, icon: Smartphone, labelKey: 'nav.devices', primary: false, adminOnly: true },
  { to: '/admin/backup', end: false, icon: HardDrive, labelKey: 'nav.backup', primary: false, adminOnly: true },
  { to: '/admin/settings', end: false, icon: SettingsIcon, labelKey: 'nav.settings', primary: false, adminOnly: true },
];

export default function AdminLayout() {
  const { user, store, logout } = useAuth();
  const t = useT();
  const items = NAV.filter((item) => !item.adminOnly || user?.role === 'admin');
  const bottomBarItems = items.filter((i) => i.primary);

  const initial = user?.name?.trim().charAt(0).toUpperCase() || '';
  const roleLabel = user?.role ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : '';

  return (
    <CanvasField className="md:flex">
      {/* ---- Sidebar (tablet and up) ---- */}
      <aside className="hidden md:flex md:w-64 md:flex-col shrink-0 md:sticky md:top-0 md:h-dvh z-20
                        glass rounded-none border-y-0 border-l-0 border-r border-royal-100/60 pt-safe">
        <div className="flex items-center gap-3 px-4 py-5">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-royal-500 to-royal-700
                          flex items-center justify-center shrink-0 shadow-royal-glow">
            <Store className="text-white" size={20} />
          </div>
          <div className="min-w-0">
            <div className="font-display font-bold text-[15px] leading-tight text-ink-900 truncate">
              {store?.name || 'Supermarket'}
            </div>
            <div className="text-[11px] leading-tight text-ink-400 capitalize truncate">
              {t('nav.adminPanel', { role: roleLabel })}
            </div>
          </div>
        </div>

        <nav className="flex-1 px-3 pb-3 space-y-1 overflow-y-auto scrollbar-none">
          {items.map(({ to, end, icon: Icon, labelKey }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `relative flex items-center gap-3 pl-4 pr-3 min-h-[46px] rounded-xl
                 text-sm font-semibold transition-all duration-150 ${
                   isActive ? 'bg-royal-50 text-royal-600' : 'text-ink-500 hover:bg-white/70 hover:text-ink-900'
                 }`
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    aria-hidden="true"
                    className={`absolute left-0 top-1/2 -translate-y-1/2 w-1 rounded-r-full bg-royal-600
                                transition-all duration-150 ${isActive ? 'h-6 opacity-100' : 'h-0 opacity-0'}`}
                  />
                  <Icon size={20} strokeWidth={isActive ? 2.4 : 2} className="shrink-0" />
                  <span className="truncate">{t(labelKey)}</span>
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="p-3 border-t border-royal-100/70 space-y-1">
          <div className="flex items-center gap-3 px-1 py-1.5">
            <div className="w-9 h-9 rounded-full bg-royal-50 text-royal-600 shrink-0
                            flex items-center justify-center font-display font-bold text-sm">
              {initial}
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-ink-900 truncate leading-tight">{user?.name}</div>
              <div className="text-[11px] text-ink-400 capitalize truncate leading-tight">{user?.role}</div>
            </div>
          </div>
          <button
            onClick={logout}
            className="w-full flex items-center gap-3 pl-4 pr-3 min-h-[44px] rounded-xl text-sm font-semibold
                       text-ink-500 transition hover:bg-danger-soft hover:text-danger"
          >
            <LogOut size={16} className="shrink-0" /> {t('common.signOut')}
          </button>
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        {/* ---- Top bar ---- */}
        <header
          className="sticky top-0 z-20 glass rounded-none border-x-0 border-t-0 border-b border-royal-100/60
                     px-3 sm:px-4 pt-safe"
        >
          <div className="flex items-center justify-between gap-2 py-2">
            <div className="flex items-center gap-3 md:hidden min-w-0">
              <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-royal-500 to-royal-700
                              flex items-center justify-center shrink-0">
                <Store className="text-white" size={20} />
              </div>
              <div className="min-w-0">
                <div className="font-display font-bold text-[15px] leading-tight text-ink-900 truncate">
                  {store?.name || 'Supermarket'}
                </div>
                <div className="text-[11px] leading-tight text-ink-400 truncate">{user?.name}</div>
              </div>
            </div>
            <div className="hidden md:block" />
            <div className="flex items-center gap-1.5 shrink-0">
              <SyncIndicator />
              {user?.role === 'admin' && (
                <>
                  <NavLink to="/admin/sellers" className="btn-icon md:hidden" title={t('nav.staff')} aria-label={t('nav.staff')}>
                    <Users size={16} />
                  </NavLink>
                  <NavLink to="/admin/settings" className="btn-icon md:hidden" title={t('nav.settings')} aria-label={t('nav.settings')}>
                    <SettingsIcon size={16} />
                  </NavLink>
                </>
              )}
              <button onClick={logout} className="btn-icon md:hidden" title={t('common.signOut')} aria-label={t('common.signOut')}>
                <LogOut size={16} />
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-3 sm:p-4 md:p-6 min-w-0 pb-24 md:pb-6">
          <Outlet />
        </main>

        {/* ---- Bottom tab bar (phones) ---- */}
        <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 glass rounded-none
                        border-x-0 border-b-0 border-t border-royal-100/60 px-2 pt-2 pb-safe">
          <div className="flex items-stretch gap-1">
            {bottomBarItems.map(({ to, end, icon: Icon, labelKey }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `flex-1 min-w-0 flex flex-col items-center justify-center gap-1 min-h-[52px] px-1 py-1.5
                   rounded-2xl text-[10px] font-semibold leading-none transition-all duration-150
                   active:scale-[0.96] ${isActive ? 'bg-royal-50 text-royal-600' : 'text-ink-400'}`
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon size={20} strokeWidth={isActive ? 2.4 : 2} />
                    <span className="max-w-full truncate">{t(labelKey)}</span>
                  </>
                )}
              </NavLink>
            ))}
          </div>
        </nav>
      </div>
    </CanvasField>
  );
}
