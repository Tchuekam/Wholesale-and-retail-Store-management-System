import React from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Store, LogOut, LayoutDashboard, Package, Users, BarChart3, Boxes, ReceiptText, Settings as SettingsIcon,
  Smartphone, HardDrive, Sparkles, ShoppingCart, UsersRound, ShoppingBag, Plus,
} from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { SyncIndicator } from '../../components/SyncIndicator';
import { CanvasField } from '../../components/ui/Surface';
import { LanguageToggle } from '../../components/LanguageCard';
import { useT, type TranslationKey } from '../../lib/i18n';

interface NavItem {
  to: string;
  end: boolean;
  icon: typeof LayoutDashboard;
  labelKey: TranslationKey;
  primary: boolean;
  adminOnly?: boolean;
}

const NAV: NavItem[] = [
  { to: '/admin', end: true, icon: LayoutDashboard, labelKey: 'nav.dashboard', primary: true },
  { to: '/admin/copilot', end: false, icon: Sparkles, labelKey: 'nav.copilot', primary: true },
  { to: '/admin/products', end: false, icon: Package, labelKey: 'nav.products', primary: true },
  { to: '/admin/inventory', end: false, icon: Boxes, labelKey: 'nav.inventory', primary: true },
  { to: '/admin/sales', end: false, icon: ReceiptText, labelKey: 'nav.sales', primary: true },
  { to: '/admin/reports', end: false, icon: BarChart3, labelKey: 'nav.reports', primary: false },
  { to: '/admin/purchasing', end: false, icon: ShoppingCart, labelKey: 'nav.purchasing', primary: false },
  { to: '/admin/customers', end: false, icon: UsersRound, labelKey: 'nav.customers', primary: false },
  { to: '/admin/sellers', end: false, icon: Users, labelKey: 'nav.staff', primary: false, adminOnly: true },
  { to: '/admin/connection', end: false, icon: Smartphone, labelKey: 'nav.devices', primary: false, adminOnly: true },
  { to: '/admin/backup', end: false, icon: HardDrive, labelKey: 'nav.backup', primary: false, adminOnly: true },
  { to: '/admin/settings', end: false, icon: SettingsIcon, labelKey: 'nav.settings', primary: false, adminOnly: true },
];

export default function AdminLayout() {
  const { user, store, logout } = useAuth();
  const navigate = useNavigate();
  const t = useT();
  const items = NAV.filter((item) => !item.adminOnly || user?.role === 'admin');
  const bottomBarItems = items.filter((i) => i.primary);

  const initial = user?.name?.trim().charAt(0).toUpperCase() || 'M';
  const roleLabel = user?.role ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : '';

  return (
    <CanvasField className="md:flex min-h-screen">
      {/* ---- Sidebar (tablet and up) ---- */}
      <aside className="hidden md:flex md:w-64 md:flex-col shrink-0 md:sticky md:top-0 md:h-dvh z-20
                        bg-white/80 dark:bg-stone-900/80 backdrop-blur-xl border-r border-stone-200/70 dark:border-stone-800 pt-safe">
        {/* Brand Header */}
        <div className="flex items-center gap-3 px-5 py-6">
          <div className="w-11 h-11 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900
                          flex items-center justify-center shrink-0 shadow-sm">
            <Store size={22} strokeWidth={2.2} />
          </div>
          <div className="min-w-0">
            <div className="font-display font-bold text-base leading-tight text-ink-900 dark:text-ink-50 truncate">
              {store?.name || 'Magida POS'}
            </div>
            <div className="text-xs text-stone-400 dark:text-stone-500 font-medium capitalize truncate mt-0.5">
              {t('nav.adminPanel', { role: roleLabel })}
            </div>
          </div>
        </div>

        {/* Navigation Items */}
        <nav className="flex-1 px-3.5 space-y-1 overflow-y-auto scrollbar-none">
          {items.map(({ to, end, icon: Icon, labelKey }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3.5 py-2.5 rounded-2xl text-xs font-semibold transition-all duration-150 ${
                  isActive
                    ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm'
                    : 'text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800/60 hover:text-stone-900 dark:hover:text-stone-100'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <Icon size={17} strokeWidth={isActive ? 2.3 : 1.8} className="shrink-0" />
                  <span className="truncate">{t(labelKey)}</span>
                </>
              )}
            </NavLink>
          ))}
        </nav>

        {/* User Card & Actions */}
        <div className="p-3.5 m-3 inset-well space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shrink-0
                              flex items-center justify-center font-display font-bold text-xs">
                {initial}
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate leading-tight">{user?.name}</div>
                <div className="text-[10px] text-stone-400 capitalize truncate">{user?.role}</div>
              </div>
            </div>
            <button
              onClick={logout}
              title={t('common.signOut')}
              className="p-1.5 rounded-full hover:bg-rose-50 dark:hover:bg-rose-950/50 text-stone-400 hover:text-rose-600 transition"
            >
              <LogOut size={14} />
            </button>
          </div>

          <div className="pt-2 border-t border-stone-200/40 dark:border-stone-800/40 flex items-center justify-between">
            <LanguageToggle />
            <button
              onClick={() => navigate('/pos')}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-[11px] font-semibold hover:bg-black dark:hover:bg-white transition"
            >
              <ShoppingBag size={12} /> Till
            </button>
          </div>
        </div>
      </aside>

      {/* Main Workspace Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Floating Action Bar */}
        <header
          className="sticky top-0 z-20 bg-canvas/80 dark:bg-stone-950/80 backdrop-blur-md px-4 sm:px-6 py-3 border-b border-stone-200/50 dark:border-stone-800/50"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 md:hidden min-w-0">
              <div className="w-9 h-9 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900
                              flex items-center justify-center shrink-0 shadow-sm">
                <Store size={18} strokeWidth={2.2} />
              </div>
              <div className="min-w-0">
                <div className="font-display font-bold text-sm leading-tight text-ink-900 dark:text-ink-50 truncate">
                  {store?.name || 'Magida'}
                </div>
                <div className="text-[10px] text-stone-400 font-medium truncate">{user?.name}</div>
              </div>
            </div>

            <div className="hidden md:flex items-center gap-2">
              <span className="text-xs font-semibold text-stone-400 uppercase tracking-wider">
                {store?.name || 'Store Hub'}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <SyncIndicator />
              <LanguageToggle className="md:hidden" />
              <button
                onClick={() => navigate('/pos')}
                className="hidden md:inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-xs font-semibold shadow-sm hover:bg-black dark:hover:bg-white transition active:scale-95"
              >
                <ShoppingBag size={14} /> Open POS Till
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 md:p-8 min-w-0 pb-28 md:pb-8">
          <Outlet />
        </main>

        {/* ---- Floating Bottom Pill Dock (Mobile & Tablets) ---- */}
        <div className="md:hidden fixed bottom-5 left-1/2 -translate-x-1/2 z-30 w-[92%] max-w-sm">
          <div className="glass-dock flex items-center justify-between px-2 py-1.5">
            {bottomBarItems.map(({ to, end, icon: Icon, labelKey }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `flex flex-col items-center justify-center gap-0.5 min-w-[48px] h-11 rounded-full transition-all duration-200 active:scale-95 ${
                    isActive
                      ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm'
                      : 'text-stone-500 hover:text-stone-900 dark:hover:text-stone-100'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon size={18} strokeWidth={isActive ? 2.4 : 1.8} />
                    <span className="text-[9px] font-semibold leading-none">{t(labelKey)}</span>
                  </>
                )}
              </NavLink>
            ))}

            {/* Quick Action Trigger Button */}
            <button
              onClick={() => navigate('/pos')}
              title="Open POS Till"
              className="w-10 h-10 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0 shadow-md active:scale-90 transition"
            >
              <Plus size={18} strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </div>
    </CanvasField>
  );
}
