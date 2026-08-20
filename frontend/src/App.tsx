import React, { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { ProtectedRoute, homeFor } from './components/ProtectedRoute';
import { ToastProvider } from './components/ui/Toast';
import { ConfirmProvider } from './components/ui/ConfirmDialog';
import { I18nProvider, useI18n, localeTag } from './lib/i18n';
import { startAutoSync, stopAutoSync } from './lib/sync';
import { startConnectionMonitoring } from './lib/connectionState';
import { setCurrency, setLocale } from './lib/format';
import { initTelemetry, trackEvent } from './lib/telemetry';
import { syncRemoteControl } from './lib/remoteControl';
import { syncBroadcastCampaigns } from './lib/broadcasts';

import { ErrorBoundary } from './components/ErrorBoundary';
import { UpdateBanner } from './components/UpdateBanner';
import { AdminPinRoute } from './components/AdminPinGate';

import Login from './pages/Login';
import Welcome from './pages/Welcome';
import SetupWizard from './pages/SetupWizard';
import AdminLayout from './pages/admin/AdminLayout';
import Dashboard from './pages/admin/Dashboard';
import Products from './pages/admin/Products';
import Inventory from './pages/admin/Inventory';
import SalesHistory from './pages/admin/SalesHistory';
import Sellers from './pages/admin/Sellers';
import ConnectionCenter from './pages/admin/ConnectionCenter';
import BackupRestore from './pages/admin/BackupRestore';
import Reports from './pages/admin/Reports';
import Copilot from './pages/admin/Copilot';
import Purchasing from './pages/admin/Purchasing';
import CustomersPage from './pages/admin/Customers';
import Settings from './pages/admin/Settings';
import POSLayout from './pages/pos/POSLayout';
import POS from './pages/pos/POS';
import MySales from './pages/pos/MySales';
import SellerSettings from './pages/pos/SellerSettings';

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

  useEffect(() => {
    initTelemetry().catch(() => {});
    syncRemoteControl().catch(() => {});
    syncBroadcastCampaigns().catch(() => {});
  }, []);

  useEffect(() => {
    if (user && store) {
      trackEvent('user_session', {
        user_id: user.id,
        user_name: user.name,
        user_role: user.role,
        store_id: store.id,
        store_name: store.name,
      }).catch(() => {});
      syncRemoteControl({ id: store.id, name: store.name, email: user.email }).catch(() => {});
    }
  }, [user, store]);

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
    if (!user) return;
    startAutoSync();
    return () => stopAutoSync();
  }, [user]);

  return null;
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
                <Routes>
                  <Route path="/welcome" element={<Welcome />} />
                  <Route path="/login" element={<Login />} />
                  <Route path="/setup" element={<SetupWizard />} />

                  {/* Admin + manager. Staff and settings are admin-only, enforced again on the server. */}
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
                    <Route path="sales" element={<SalesHistory />} />
                    <Route path="reports" element={<Reports />} />
                    {/* Intelligence: available to managers too — these are the
                        screens that change what a manager does each morning. */}
                    <Route path="copilot" element={<Copilot />} />
                    <Route path="purchasing" element={<Purchasing />} />
                    <Route path="customers" element={<CustomersPage />} />
                    {/* Sensitive: staff, security, backup/restore and store
                        configuration sit behind the Admin PIN as well as the
                        admin role. Selling never asks for it. */}
                    <Route
                      path="sellers"
                      element={
                        <ProtectedRoute roles={['admin']}>
                          <AdminPinRoute>
                            <Sellers />
                          </AdminPinRoute>
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="connection"
                      element={
                        <ProtectedRoute roles={['admin']}>
                          <AdminPinRoute>
                            <ConnectionCenter />
                          </AdminPinRoute>
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="backup"
                      element={
                        <ProtectedRoute roles={['admin']}>
                          <AdminPinRoute>
                            <BackupRestore />
                          </AdminPinRoute>
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="settings"
                      element={
                        <ProtectedRoute roles={['admin']}>
                          <AdminPinRoute>
                            <Settings />
                          </AdminPinRoute>
                        </ProtectedRoute>
                      }
                    />
                  </Route>

                  {/* The till. Managers and admins can open it too — small shops share a device. */}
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
                {/* Outside Routes: a published update is worth knowing about on any screen */}
                <UpdateBanner />
              </BrowserRouter>
            </AuthProvider>
          </ConfirmProvider>
        </ToastProvider>
      </I18nProvider>
    </ErrorBoundary>
  );
}
