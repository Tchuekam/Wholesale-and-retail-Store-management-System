import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './lib/auth';
import { ProtectedRoute, homeFor } from './components/ProtectedRoute';
import { ToastProvider } from './components/ui/Toast';
import { ConfirmProvider } from './components/ui/ConfirmDialog';
import { I18nProvider, useI18n, localeTag } from './lib/i18n';
import { startAutoSync, stopAutoSync } from './lib/sync';
import { startLiveSync, stopLiveSync } from './lib/liveSync';
import { startConnectionMonitoring } from './lib/connectionState';
import { setCurrency, setLocale } from './lib/format';
import { initTelemetry, track } from './lib/telemetry';
import { syncRemoteControl, sendNativeHeartbeat, getClientBlockState } from './lib/remoteControl';
import { syncBroadcastCampaigns } from './lib/broadcasts';
import { startSession, updateSessionContext } from './lib/sessionTracker';
import { initErrorTracker } from './lib/analytics/errorTracker';
import { initRemoteConfig, syncRemoteConfig, getRemoteConfig } from './lib/analytics/remoteConfig';
import { setIdentityContext } from './lib/identity';
import { useRouteAnalytics } from './lib/analytics/useRouteAnalytics';
import { trackStartupTime } from './lib/analytics/perfTracker';
import { MagidaEvent } from './lib/analytics/events';
import { MaintenanceScreen } from './components/MaintenanceScreen';

import { ErrorBoundary } from './components/ErrorBoundary';
import { UpdateBanner } from './components/UpdateBanner';
import { InstallAppBanner } from './components/InstallAppBanner';
import { AdminPinRoute } from './components/AdminPinGate';
import { initPwaInstall } from './lib/pwaInstall';

import Login from './pages/Login';
import Welcome from './pages/Welcome';
import AdminLayout from './pages/admin/AdminLayout';
import POSLayout from './pages/pos/POSLayout';

// Route-level code splitting keeps cold-start bundle light on budget Android devices
const SetupWizard = lazy(() => import('./pages/SetupWizard'));
const DownloadApp = lazy(() => import('./pages/DownloadApp'));
const Dashboard = lazy(() => import('./pages/admin/Dashboard'));
const Products = lazy(() => import('./pages/admin/Products'));
const Inventory = lazy(() => import('./pages/admin/Inventory'));
const SalesHistory = lazy(() => import('./pages/admin/SalesHistory'));
const Sellers = lazy(() => import('./pages/admin/Sellers'));
const ConnectionCenter = lazy(() => import('./pages/admin/ConnectionCenter'));
const BackupRestore = lazy(() => import('./pages/admin/BackupRestore'));
const Reports = lazy(() => import('./pages/admin/Reports'));
const VisualCounter = lazy(() => import('./pages/admin/VisualCounter'));
const Copilot = lazy(() => import('./pages/admin/Copilot'));
const Purchasing = lazy(() => import('./pages/admin/Purchasing'));
const Dues = lazy(() => import('./pages/admin/Dues'));
const CustomersPage = lazy(() => import('./pages/admin/Customers'));
const Settings = lazy(() => import('./pages/admin/Settings'));
const POS = lazy(() => import('./pages/pos/POS'));
const MySales = lazy(() => import('./pages/pos/MySales'));
const SellerSettings = lazy(() => import('./pages/pos/SellerSettings'));

function RouteLoader() {
  return (
    <div className="min-h-[40vh] flex items-center justify-center p-8 text-ink/40">
      <Loader2 size={24} className="animate-spin" />
    </div>
  );
}

function HomeRedirect() {
  const { user, loading, entryScreen } = useAuth();
  if (loading) return null;
  // Signed out used to land on /admin, which is how a logged-out device ended up
  // looking at the hub. It now lands on the entry screen for its state.
  if (!user) return <Navigate to={entryScreen} replace />;
  return <Navigate to={homeFor(user.role)} replace />;
}

/**
 * Cross-cutting concerns that need the signed-in user: background sync, and the
 * currency every screen formats with. Also manages telemetry and remote control.
 */
function SessionEffects() {
  const { user, store } = useAuth();
  const { language } = useI18n();

  // The effects below follow who is signed in to which store, not every new
  // profile object: re-running them on object identity restarted sync and sent
  // a heartbeat each time the profile was refreshed. They read the latest names
  // through this ref.
  const userId = user?.id;
  const userRole = user?.role;
  const storeId = store?.id;
  const identity = useRef({ user, store });
  identity.current = { user, store };

  // Route analytics — fires SCREEN_VIEWED on every navigation
  useRouteAnalytics();

  // One-time platform initialization
  useEffect(() => {
    // Capture browser PWA install event early so Install buttons work immediately
    initPwaInstall();
    // Order matters: identity → config → telemetry → session → errors → perf
    initRemoteConfig();
    initTelemetry().catch(() => {});
    startSession().catch(() => {});
    initErrorTracker();
    trackStartupTime();
    syncRemoteControl().catch(() => {});
    syncBroadcastCampaigns().catch(() => {});
    // Refresh remote config every 30 minutes
    const configRefreshId = setInterval(() => syncRemoteConfig().catch(() => {}), 30 * 60 * 1000);
    return () => clearInterval(configRefreshId);
  }, []);

  // Live heartbeat every 60s & on foreground resume
  useEffect(() => {
    const beat = () => {
      const { user, store } = identity.current;
      sendNativeHeartbeat(
        store ? { id: store.id, name: store.name, email: user?.email } : undefined,
        user ? { id: user.id, name: user.name, role: user.role } : undefined
      ).catch(() => {});
    };

    const heartbeatId = setInterval(beat, 60 * 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') beat();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(heartbeatId);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [userId, storeId]);

  // Update identity context + heartbeat when the signed-in user or store changes
  useEffect(() => {
    const { user, store } = identity.current;
    if (user && store) {
      setIdentityContext({ userId: String(user.id), storeId: String(store.id) });
      updateSessionContext({ userId: String(user.id), storeId: String(store.id) }).catch(() => {});
      track(MagidaEvent.SESSION_STARTED, {
        user_role: user.role,
        store_id: store.id,
        store_name: store.name,
      }).catch(() => {});
      syncRemoteControl(
        { id: store.id, name: store.name, email: user.email },
        { id: user.id, name: user.name, role: user.role }
      ).catch(() => {});
    } else if (!user) {
      setIdentityContext({ userId: null, storeId: null });
    }
  }, [userId, userRole, storeId]);

  useEffect(() => {
    setCurrency(store?.currency);
  }, [store?.currency]);

  useEffect(() => {
    setLocale(localeTag(language));
  }, [language]);

  useEffect(() => {
    const stopMonitoring = startConnectionMonitoring();
    return () => {
      stopMonitoring?.();
    };
  }, []);

  useEffect(() => {
    if (userId == null) return;
    startAutoSync();
    return () => stopAutoSync();
  }, [userId]);

  // Live feed from the hub: other devices' changes show here within a second.
  // Reopened per user and store, since the stream is bound to the token's store.
  useEffect(() => {
    if (userId == null) return;
    startLiveSync();
    return () => stopLiveSync();
  }, [userId, storeId]);

  return null;
}

function MaintenanceGate({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [config, setConfig] = useState(getRemoteConfig());
  const [blockState, setBlockState] = useState(getClientBlockState());

  useEffect(() => {
    const syncState = () => {
      setConfig(getRemoteConfig());
      setBlockState(getClientBlockState());
    };
    const id = setInterval(syncState, 15000);
    window.addEventListener('magida:control-updated', syncState);
    return () => {
      clearInterval(id);
      window.removeEventListener('magida:control-updated', syncState);
    };
  }, []);

  if (blockState.blocked) {
    return <MaintenanceScreen mode="blocked" reason={blockState.blocked_reason} />;
  }

  if (blockState.store_suspended) {
    return <MaintenanceScreen mode="suspended" reason={blockState.store_suspended_reason} />;
  }

  // Owners always get through, so they can see and fix their shop while the
  // platform is in maintenance; the roles listed by the platform do too.
  const roleAllowed = user?.role === 'admin' || (config.maintenance_allowed_roles ?? ['admin']).includes(user?.role ?? '');

  if (config.maintenance_mode && !roleAllowed) {
    return <MaintenanceScreen mode="maintenance" message={config.maintenance_message} endAt={config.maintenance_end} />;
  }

  return <>{children}</>;
}

export default function App() {
  return (
    <ErrorBoundary>
      <I18nProvider>
        <ToastProvider>
          <ConfirmProvider>
            <AuthProvider>
              <BrowserRouter>
                <SessionEffects />
                <MaintenanceGate>
                  <Suspense fallback={<RouteLoader />}>
                  <Routes>
                    <Route path="/welcome" element={<Welcome />} />
                    <Route path="/login" element={<Login />} />
                    <Route path="/setup" element={<SetupWizard />} />
                    <Route path="/download" element={<DownloadApp />} />

                    {/* Admin + manager routes */}
                    <Route
                      path="/admin"
                      element={
                        <ProtectedRoute roles={['admin', 'manager']}>
                          <AdminLayout />
                        </ProtectedRoute>
                      }
                    >
                      <Route index element={<Dashboard />} />
                      <Route path="products" element={<Products />} />
                      <Route path="inventory" element={<Inventory />} />
                      <Route path="vision" element={<VisualCounter />} />
                      <Route path="sales" element={<SalesHistory />} />
                      <Route path="reports" element={<Reports />} />
                      <Route path="copilot" element={<Copilot />} />
                      <Route path="purchasing" element={<Purchasing />} />
                      <Route path="dues" element={<Dues />} />
                      <Route path="customers" element={<CustomersPage />} />
                      <Route
                        path="sellers"
                        element={
                          <ProtectedRoute roles={['admin']}>
                            <AdminPinRoute><Sellers /></AdminPinRoute>
                          </ProtectedRoute>
                        }
                      />
                      <Route
                        path="connection"
                        element={
                          <ProtectedRoute roles={['admin']}>
                            <AdminPinRoute><ConnectionCenter /></AdminPinRoute>
                          </ProtectedRoute>
                        }
                      />
                      <Route
                        path="backup"
                        element={
                          <ProtectedRoute roles={['admin']}>
                            <AdminPinRoute><BackupRestore /></AdminPinRoute>
                          </ProtectedRoute>
                        }
                      />
                      <Route
                        path="settings"
                        element={
                          <ProtectedRoute roles={['admin']}>
                            <AdminPinRoute><Settings /></AdminPinRoute>
                          </ProtectedRoute>
                        }
                      />
                    </Route>

                    {/* The till */}
                    <Route
                      path="/pos"
                      element={
                        <ProtectedRoute>
                          <POSLayout />
                        </ProtectedRoute>
                      }
                    >
                      <Route index element={<POS />} />
                      <Route path="my-sales" element={<MySales />} />
                      <Route path="settings" element={<SellerSettings />} />
                    </Route>

                    <Route path="/" element={<HomeRedirect />} />
                    <Route path="*" element={<HomeRedirect />} />
                  </Routes>
                  </Suspense>
                </MaintenanceGate>
                {/* Outside Routes: install & update prompts show cleanly when applicable */}
                <InstallAppBanner />
                <UpdateBanner />
              </BrowserRouter>
            </AuthProvider>
          </ConfirmProvider>
        </ToastProvider>
      </I18nProvider>
    </ErrorBoundary>
  );
}
