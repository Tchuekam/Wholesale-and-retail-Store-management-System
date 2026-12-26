import React, { useState, useEffect } from 'react';
import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom';
import {
  Store, LogOut, LayoutDashboard, Package, Users, BarChart3, Boxes, ReceiptText, Settings as SettingsIcon,
  Smartphone, HardDrive, MessageSquareText, ShoppingCart, UsersRound, ShoppingBag, Menu, X, MoreHorizontal,
  RefreshCw, CheckCircle2, ArrowUpCircle, ScanEye, CreditCard,
} from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { SyncIndicator } from '../../components/SyncIndicator';
import { StoreSwitcher } from '../../components/StoreSwitcher';
import { GlobalAgentWidget } from '../../components/GlobalAgentWidget';
import { CanvasField } from '../../components/ui/Surface';
import { LanguageToggle } from '../../components/LanguageCard';
import { useT, type TranslationKey } from '../../lib/i18n';
import { roleLabelKey } from '../../lib/people';
import { capitalizeFirst } from '../../lib/format';
import { APP_VERSION, COMMIT_HASH, shortCommit, forceCheckForUpdate, applyUpdate, type UpdateInfo } from '../../lib/appUpdate';

interface NavItem {
  to: string;
  end: boolean;
  icon: typeof LayoutDashboard;
  labelKey: TranslationKey;
  /** Shorter label for the phone dock, where the full one would be cut off. */
  shortLabelKey?: TranslationKey;
  group: 'operations' | 'analytics' | 'administration';
  primary: boolean;
  adminOnly?: boolean;
}

interface NavGroup {
  id: 'operations' | 'analytics' | 'administration';
  labelKey: TranslationKey;
}

const NAV_GROUPS: NavGroup[] = [
  { id: 'operations', labelKey: 'nav.operations' },
  { id: 'analytics', labelKey: 'nav.analytics' },
  { id: 'administration', labelKey: 'nav.administration' },
];

const NAV: NavItem[] = [
  // Operations / Core Commerce
  { to: '/admin', end: true, icon: LayoutDashboard, labelKey: 'nav.dashboard', shortLabelKey: 'nav.dashboardShort', group: 'operations', primary: true },
  { to: '/admin/copilot', end: false, icon: MessageSquareText, labelKey: 'nav.copilot', group: 'operations', primary: false },
  { to: '/admin/products', end: false, icon: Package, labelKey: 'nav.products', group: 'operations', primary: true },
  { to: '/admin/inventory', end: false, icon: Boxes, labelKey: 'nav.inventory', group: 'operations', primary: false },
  { to: '/admin/vision', end: false, icon: ScanEye, labelKey: 'nav.visualCounter', group: 'operations', primary: false },
  { to: '/admin/sales', end: false, icon: ReceiptText, labelKey: 'nav.sales', group: 'operations', primary: true },

  // Analytics & Growth
  { to: '/admin/reports', end: false, icon: BarChart3, labelKey: 'nav.reports', group: 'analytics', primary: true },
  { to: '/admin/purchasing', end: false, icon: ShoppingCart, labelKey: 'nav.purchasing', group: 'analytics', primary: false },
  { to: '/admin/dues', end: false, icon: CreditCard, labelKey: 'nav.dues', group: 'analytics', primary: false },
  { to: '/admin/customers', end: false, icon: UsersRound, labelKey: 'nav.customers', group: 'analytics', primary: false },

  // System & Management
  { to: '/admin/sellers', end: false, icon: Users, labelKey: 'nav.staff', group: 'administration', primary: false, adminOnly: true },
  { to: '/admin/connection', end: false, icon: Smartphone, labelKey: 'nav.devices', group: 'administration', primary: false, adminOnly: true },
  { to: '/admin/backup', end: false, icon: HardDrive, labelKey: 'nav.backup', group: 'administration', primary: false, adminOnly: true },
  { to: '/admin/settings', end: false, icon: SettingsIcon, labelKey: 'nav.settings', group: 'administration', primary: false, adminOnly: true },
];

export default function AdminLayout() {
  const { user, store, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const t = useT();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkMessage, setCheckMessage] = useState<string | null>(null);
  const displayCommit = shortCommit(COMMIT_HASH);

  useEffect(() => {
    const syncSwReady = () => {
      forceCheckForUpdate()
        .then((found) => {
          if (found) setUpdateInfo(found);
        })
        .catch(() => {});
    };
    if ((window as any).__magidaSwUpdateReady) syncSwReady();
    window.addEventListener('magida:sw-update-ready', syncSwReady);
    return () => window.removeEventListener('magida:sw-update-ready', syncSwReady);
  }, []);

  async function handleCheckUpdate() {
    if (checkingUpdate || applyingUpdate) return;
    setCheckingUpdate(true);
    setCheckMessage(null);
    try {
      const found = await forceCheckForUpdate();
      if (found) {
        setUpdateInfo(found);
        setCheckMessage(null);
      } else {
        setUpdateInfo(null);
        setCheckMessage(t('update.upToDate'));
        setTimeout(() => setCheckMessage(null), 3500);
      }
    } catch {
      setCheckMessage(t('update.checkFailed'));
      setTimeout(() => setCheckMessage(null), 3500);
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handleApplyUpdate() {
    if (applyingUpdate) return;
    setApplyingUpdate(true);
    try {
      await applyUpdate(updateInfo);
    } finally {
      setApplyingUpdate(false);
    }
  }

  const items = NAV.filter((item) => !item.adminOnly || user?.role === 'admin');
  const bottomBarItems = items.filter((i) => i.primary);

  // Check if current route is one of the secondary items not directly in the bottom dock
  const isSecondaryActive = items.some(
    (item) =>
      !bottomBarItems.some((b) => b.to === item.to) &&
      (item.end ? location.pathname === item.to : location.pathname.startsWith(item.to))
  );

  // Close mobile drawer on route change
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  // Close mobile drawer on Escape key
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Lock body scroll when mobile drawer is open
  useEffect(() => {
    if (mobileMenuOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [mobileMenuOpen]);

  /**
   * Sign out of the hub.
   *
   * `replace` matters: without it the dashboard stays one Back press away in
   * history, and although ProtectedRoute would now bounce the request, the
   * flash of a protected URL is exactly the thing sign-out is supposed to end.
   */
  function handleSignOut() {
    logout();
    navigate('/login', { replace: true });
  }

  const initial = user?.name?.trim().charAt(0).toUpperCase() || 'M';
  const roleLabel = user?.role ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : '';

  return (
    <CanvasField className="lg:flex min-h-screen">
      {/* ---- Desktop Sidebar (tablet and up) ---- */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col shrink-0 lg:sticky lg:top-0 lg:h-dvh z-20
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
            <div className="text-xs text-stone-400 dark:text-stone-500 font-medium truncate mt-0.5">
              {capitalizeFirst(t('nav.adminPanel', { role: roleLabel.toLocaleLowerCase() }))}
            </div>
          </div>
        </div>

        {/* Multi-store switcher for authenticated owners/managers */}
        <StoreSwitcher />

        {/* Grouped Navigation */}
        <nav className="flex-1 overflow-y-auto px-3 space-y-4 text-xs font-medium">
          {NAV_GROUPS.map((group) => {
            const groupItems = items.filter((i) => i.group === group.id);
            if (groupItems.length === 0) return null;
            return (
              <div key={group.id} className="space-y-0.5">
                <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-stone-400 dark:text-stone-500">
                  {t(group.labelKey)}
                </div>
                {groupItems.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      `flex items-center gap-3 px-3 py-2 rounded-xl transition duration-150 ${
                        isActive
                          ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 font-semibold shadow-sm'
                          : 'text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800/60 hover:text-stone-900 dark:hover:text-stone-200'
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <item.icon size={16} strokeWidth={isActive ? 2.2 : 1.8} className="shrink-0" />
                        <span className="truncate">{t(item.labelKey)}</span>
                      </>
                    )}
                  </NavLink>
                ))}
              </div>
            );
          })}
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
                <div className="text-[10px] text-stone-400 truncate">{t(roleLabelKey(user?.role))}</div>
              </div>
            </div>
            <button
              onClick={handleSignOut}
              title={t('common.signOut')}
              className="p-1.5 rounded-full hover:bg-rose-50 dark:hover:bg-rose-950/50 text-stone-400 hover:text-rose-600 transition"
            >
              <LogOut size={14} />
            </button>
          </div>

          <div className="pt-2 border-t border-stone-200/40 dark:border-stone-800/40 flex items-center justify-between">
            <LanguageToggle align="left" />
            <button
              onClick={() => navigate('/pos')}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-[11px] font-semibold hover:bg-black dark:hover:bg-white transition"
            >
              <ShoppingBag size={12} /> {t('nav.till')}
            </button>
          </div>

          {/* System Version & Update Action */}
          <div className="pt-2 border-t border-stone-200/40 dark:border-stone-800/40 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[10px] text-stone-400 dark:text-stone-500 font-mono">
              <div className="flex items-center gap-1 shrink-0" title={`v${APP_VERSION} (#${COMMIT_HASH})`}>
                <span className="font-bold text-stone-700 dark:text-stone-300">v{APP_VERSION}</span>
                <span className="text-[9px] opacity-70">#{displayCommit}</span>
              </div>
              <button
                onClick={handleCheckUpdate}
                disabled={checkingUpdate || applyingUpdate}
                title={t('update.check')}
                className="flex items-center gap-1 px-1.5 py-1.5 -my-1 rounded hover:bg-stone-200/60 dark:hover:bg-stone-800 text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 transition shrink-0"
              >
                <RefreshCw size={10} className={checkingUpdate ? 'animate-spin' : ''} />
                <span className="text-[9px]">{checkingUpdate ? t('update.checking') : t('update.label')}</span>
              </button>
            </div>
            {checkMessage && !updateInfo && (
              <div className="text-[10px] text-stone-500 dark:text-stone-400 text-right truncate">
                {checkMessage}
              </div>
            )}
          </div>

          {updateInfo && (
            <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-[11px] text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-1.5">
              <span className="truncate font-semibold" title={updateInfo.commit ? `v${updateInfo.version} #${updateInfo.commit}` : `v${updateInfo.version}`}>
                {t('update.ready', { version: updateInfo.commit ? `${updateInfo.version} #${updateInfo.commit}` : updateInfo.version })}
              </span>
              <button
                onClick={handleApplyUpdate}
                disabled={applyingUpdate}
                className="px-2.5 py-1 rounded-full bg-emerald-600 text-white font-bold text-[10px] shrink-0 hover:bg-emerald-700 disabled:opacity-60 inline-flex items-center gap-1"
              >
                {applyingUpdate && <RefreshCw size={10} className="animate-spin" />}
                {applyingUpdate ? t('update.updating') : t('update.download')}
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* ---- Slide-Over Mobile Navigation Drawer ---- */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label={t('nav.menu')}>
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-sm transition-opacity animate-fade-in"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />

          {/* Drawer Panel */}
          <aside className="relative w-[84%] max-w-xs bg-white dark:bg-stone-900 h-dvh shadow-2xl flex flex-col z-10 border-r border-stone-200/70 dark:border-stone-800 animate-slide-right pt-safe">
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-stone-200/50 dark:border-stone-800/60 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0 shadow-sm">
                  <Store size={20} strokeWidth={2.2} />
                </div>
                <div className="min-w-0">
                  <div className="font-display font-bold text-sm leading-tight text-ink-900 dark:text-ink-50 truncate">
                    {store?.name || 'Magida POS'}
                  </div>
                  <div className="text-[11px] text-stone-400 font-medium truncate mt-0.5">
                    {capitalizeFirst(t('nav.adminPanel', { role: roleLabel.toLocaleLowerCase() }))}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setMobileMenuOpen(false)}
                className="w-8 h-8 shrink-0 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 flex items-center justify-center hover:bg-stone-200 dark:hover:bg-stone-700 transition active:scale-95"
                aria-label={t('common.close')}
              >
                <X size={16} />
              </button>
            </div>

            <div className="pt-3 shrink-0">
              <StoreSwitcher onSwitched={() => setMobileMenuOpen(false)} />
            </div>

            {/* Navigation Groups */}
            <nav className="flex-1 px-3 py-3 space-y-4 overflow-y-auto overscroll-contain">
              {NAV_GROUPS.map((group) => {
                const groupItems = items.filter((item) => item.group === group.id);
                if (groupItems.length === 0) return null;
                return (
                  <div key={group.id} className="space-y-1">
                    <div className="px-3 text-[10px] font-bold text-stone-400 dark:text-stone-500 uppercase tracking-wider">
                      {t(group.labelKey)}
                    </div>
                    {groupItems.map(({ to, end, icon: Icon, labelKey }) => (
                      <NavLink
                        key={to}
                        to={to}
                        end={end}
                        onClick={() => setMobileMenuOpen(false)}
                        className={({ isActive }) =>
                          `flex items-center gap-3 px-3.5 py-2.5 rounded-2xl text-xs font-semibold transition-all duration-150 active:scale-[0.98] ${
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
                  </div>
                );
              })}
            </nav>

            {/* User Card & Actions in Drawer */}
            <div className="p-3.5 m-3 inset-well space-y-2.5 shrink-0 pb-safe">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shrink-0 flex items-center justify-center font-display font-bold text-xs">
                    {initial}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate leading-tight">{user?.name}</div>
                    <div className="text-[10px] text-stone-400 truncate">{t(roleLabelKey(user?.role))}</div>
                  </div>
                </div>
                <button
                  onClick={() => {
                    setMobileMenuOpen(false);
                    handleSignOut();
                  }}
                  title={t('common.signOut')}
                  className="p-1.5 rounded-full hover:bg-rose-50 dark:hover:bg-rose-950/50 text-stone-400 hover:text-rose-600 transition active:scale-95"
                >
                  <LogOut size={15} />
                </button>
              </div>

              <div className="pt-2 border-t border-stone-200/40 dark:border-stone-800/40 flex items-center justify-between">
                <LanguageToggle align="left" />
                <button
                  onClick={() => {
                    setMobileMenuOpen(false);
                    navigate('/pos');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-[11px] font-semibold hover:bg-black dark:hover:bg-white transition active:scale-95"
                >
                  <ShoppingBag size={12} /> {t('nav.till')}
                </button>
              </div>

              <div className="pt-2 border-t border-stone-200/40 dark:border-stone-800/40 flex items-center justify-between gap-2 text-[10px] text-stone-400 dark:text-stone-500 font-mono">
                <div className="flex items-center gap-1 shrink-0">
                  <span className="font-bold text-stone-700 dark:text-stone-300">v{APP_VERSION}</span>
                  <span className="text-[9px] opacity-70">#{displayCommit}</span>
                </div>
                <button
                  onClick={handleCheckUpdate}
                  disabled={checkingUpdate || applyingUpdate}
                  className="flex items-center gap-1 px-1.5 py-1.5 -my-1 rounded hover:bg-stone-200/60 dark:hover:bg-stone-800 text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 transition shrink-0"
                >
                  <RefreshCw size={10} className={checkingUpdate ? 'animate-spin' : ''} />
                  <span className="text-[9px]">{checkingUpdate ? t('update.checking') : t('update.label')}</span>
                </button>
              </div>

              {updateInfo && (
                <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-[11px] text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-1.5">
                  <span className="truncate font-semibold">
                    {t('update.ready', { version: updateInfo.commit ? `${updateInfo.version} #${updateInfo.commit}` : updateInfo.version })}
                  </span>
                  <button
                    onClick={handleApplyUpdate}
                    disabled={applyingUpdate}
                    className="px-2.5 py-1 rounded-full bg-emerald-600 text-white font-bold text-[10px] shrink-0 hover:bg-emerald-700 disabled:opacity-60 inline-flex items-center gap-1"
                  >
                    {applyingUpdate && <RefreshCw size={10} className="animate-spin" />}
                    {applyingUpdate ? t('update.updating') : t('update.download')}
                  </button>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* ---- Main Workspace Area ---- */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Floating Action Bar */}
        <header
          className="sticky top-0 z-20 bg-canvas/80 dark:bg-stone-950/80 backdrop-blur-md px-3 sm:px-6 py-3 border-b border-stone-200/50 dark:border-stone-800/50"
        >
          <div className="flex items-center justify-between gap-3">
            {/* Mobile Header: Menu Hamburger + Store Branding */}
            <div className="flex items-center gap-2.5 lg:hidden min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="w-9 h-9 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-800 text-stone-700 dark:text-stone-300 flex items-center justify-center shrink-0 shadow-xs hover:bg-stone-100 dark:hover:bg-stone-800 transition active:scale-95"
                title={t('nav.menu')}
                aria-label={t('nav.menu')}
              >
                <Menu size={18} strokeWidth={2.2} />
              </button>
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900
                                flex items-center justify-center shrink-0 shadow-xs">
                  <Store size={16} strokeWidth={2.2} />
                </div>
                <div className="min-w-0">
                  <div className="font-display font-bold text-xs sm:text-sm leading-tight text-ink-900 dark:text-ink-50 truncate">
                    {store?.name || 'Magida'}
                  </div>
                  <div className="text-[10px] text-stone-400 font-medium truncate">{user?.name}</div>
                </div>
              </div>
            </div>

            {/* Desktop Header Breadcrumb */}
            <div className="hidden lg:flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-stone-400 uppercase tracking-wider truncate" title={store?.name || 'Store Hub'}>
                {store?.name || 'Store Hub'}
              </span>
            </div>

            {/* Top Right Controls */}
            <div className="flex items-center gap-2 shrink-0">
              <SyncIndicator />
              <LanguageToggle className="hidden sm:inline-flex" />
              <button
                onClick={() => navigate('/pos')}
                className="hidden lg:inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-xs font-semibold shadow-sm hover:bg-black dark:hover:bg-white transition active:scale-95"
              >
                <ShoppingBag size={14} /> {t('nav.openTill')}
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 min-w-0 pb-40 lg:pb-8">
          <Outlet />
        </main>

        {/* ---- Floating Bottom Pill Dock (Mobile & Tablets) ---- */}
        <div className="lg:hidden fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-30 w-[calc(100%-1.5rem)] max-w-sm">
          <div className="glass-dock flex items-center justify-between gap-0.5 px-1.5 py-1.5">
            {bottomBarItems.map(({ to, end, icon: Icon, labelKey, shortLabelKey }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 px-0.5 h-11 rounded-full transition-all duration-200 active:scale-95 ${
                    isActive
                      ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm'
                      : 'text-stone-500 hover:text-stone-900 dark:hover:text-stone-100'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon size={18} strokeWidth={isActive ? 2.4 : 1.8} />
                    <span className="text-[9px] font-semibold leading-none tracking-tight truncate max-w-full">{t(shortLabelKey ?? labelKey)}</span>
                  </>
                )}
              </NavLink>
            ))}

            {/* "More" Trigger Button for Reports, Purchasing, Customers, Settings, etc. */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              title={t('nav.more')}
              aria-label={t('nav.more')}
              className={`flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 px-0.5 h-11 rounded-full transition-all duration-200 active:scale-95 ${
                isSecondaryActive || mobileMenuOpen
                  ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm'
                  : 'text-stone-500 hover:text-stone-900 dark:hover:text-stone-100'
              }`}
            >
              <MoreHorizontal size={18} strokeWidth={isSecondaryActive || mobileMenuOpen ? 2.4 : 1.8} />
              <span className="text-[9px] font-semibold leading-none tracking-tight truncate max-w-full">{t('nav.more')}</span>
            </button>

            {/* Quick Action Trigger Button for POS Till */}
            <button
              onClick={() => navigate('/pos')}
              title={t('nav.openTill')}
              aria-label={t('nav.openTill')}
              className="w-10 h-10 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0 shadow-md active:scale-90 transition"
            >
              <ShoppingBag size={18} />
            </button>
          </div>
        </div>
      </div>
      <GlobalAgentWidget />
    </CanvasField>
  );
}
