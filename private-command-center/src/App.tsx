import React, { useCallback, useEffect, useState } from 'react';
import {
  ccApi,
  getDefaultHubUrl,
  getStoredToken,
  onUnauthorized,
  saveStoredToken,
} from './lib/api';
import type { AdminIdentity, PageId, ServerDiagnostics } from './types';
import { ToastProvider } from './components/Ui';
import { LoginView } from './components/LoginView';
import { Layout } from './components/Layout';
import { OverviewPage } from './pages/OverviewPage';
import { StoresPage } from './pages/StoresPage';
import { UsersPage } from './pages/UsersPage';
import { LiveSessionsPage } from './pages/LiveSessionsPage';
import { RemoteControlPage } from './pages/RemoteControlPage';
import { BroadcastsPage } from './pages/BroadcastsPage';
import { HealthErrorsPage } from './pages/HealthErrorsPage';
import { AuditSettingsPage } from './pages/AuditSettingsPage';

function CommandCenterShell() {
  const [admin, setAdmin] = useState<AdminIdentity | null>(null);
  const [server, setServer] = useState<ServerDiagnostics | null>(null);
  const [hubUrl, setHubUrl] = useState(getDefaultHubUrl());
  const [booting, setBooting] = useState(() => Boolean(getStoredToken()));

  const [activePage, setActivePage] = useState<PageId>('overview');
  const [selectedStoreId, setSelectedStoreId] = useState<number | null>(null);
  const [maintenanceMode, setMaintenanceMode] = useState(false);

  const [autoRefresh, setAutoRefresh] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem('magida_cc_theme') === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('magida_cc_theme', darkMode ? 'dark' : 'light');
    } catch {}
  }, [darkMode]);

  const handleSignOut = useCallback(() => {
    ccApi.logout().catch(() => {});
    saveStoredToken(null);
    setAdmin(null);
    setServer(null);
  }, []);

  useEffect(() => {
    onUnauthorized(() => {
      saveStoredToken(null);
      setAdmin(null);
      setServer(null);
    });
    return () => onUnauthorized(null);
  }, []);

  const hydrateSession = useCallback(async () => {
    try {
      const [meRes, cfgRes] = await Promise.all([ccApi.me(), ccApi.getConfig().catch(() => null)]);
      setAdmin(meRes.admin);
      setServer(meRes.server);
      if (cfgRes) {
        setMaintenanceMode(Boolean(cfgRes.remote_config?.maintenance_mode));
      }
    } catch {
      saveStoredToken(null);
      setAdmin(null);
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    if (getStoredToken()) {
      hydrateSession();
    }
  }, [hydrateSession]);

  const triggerRefresh = useCallback(() => {
    setRefreshing(true);
    setRefreshTick((t) => t + 1);
    ccApi
      .me()
      .then((res) => setServer(res.server))
      .catch(() => {})
      .finally(() => {
        setTimeout(() => setRefreshing(false), 300);
      });
  }, []);

  useEffect(() => {
    if (!admin || !autoRefresh) return;
    const id = setInterval(() => {
      setRefreshTick((t) => t + 1);
    }, 15_000);
    return () => clearInterval(id);
  }, [admin, autoRefresh]);

  if (booting) {
    return (
      <div className="min-h-screen bg-canvas dark:bg-stone-950 flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-stone-300 border-t-stone-900 dark:border-stone-700 dark:border-t-stone-100 animate-spin" />
      </div>
    );
  }

  if (!admin) {
    return (
      <LoginView
        onSuccess={(adm, url) => {
          setAdmin(adm);
          setHubUrl(url);
          hydrateSession();
        }}
      />
    );
  }

  function openStore(storeId: number) {
    setSelectedStoreId(storeId);
    setActivePage('stores');
  }

  function navigate(page: PageId) {
    if (page !== 'stores') setSelectedStoreId(null);
    setActivePage(page);
  }

  return (
    <Layout
      activePage={activePage}
      onNavigate={navigate}
      admin={admin}
      server={server}
      hubUrl={hubUrl}
      maintenanceMode={maintenanceMode}
      autoRefresh={autoRefresh}
      onToggleAutoRefresh={() => setAutoRefresh((v) => !v)}
      refreshing={refreshing}
      onRefresh={triggerRefresh}
      onSignOut={handleSignOut}
      darkMode={darkMode}
      onToggleDarkMode={() => setDarkMode((d) => !d)}
    >
      {activePage === 'overview' && (
        <OverviewPage
          refreshTick={refreshTick}
          onOpenStore={openStore}
          onNavigate={(p) => navigate(p)}
        />
      )}
      {activePage === 'stores' && (
        <StoresPage
          refreshTick={refreshTick}
          selectedStoreId={selectedStoreId}
          onSelectStore={setSelectedStoreId}
        />
      )}
      {activePage === 'users' && (
        <UsersPage refreshTick={refreshTick} onOpenStore={openStore} />
      )}
      {activePage === 'sessions' && (
        <LiveSessionsPage refreshTick={refreshTick} onOpenStore={openStore} />
      )}
      {activePage === 'remote' && (
        <RemoteControlPage
          refreshTick={refreshTick}
          onMaintenanceChanged={setMaintenanceMode}
        />
      )}
      {activePage === 'broadcasts' && <BroadcastsPage refreshTick={refreshTick} />}
      {activePage === 'health' && <HealthErrorsPage refreshTick={refreshTick} />}
      {activePage === 'audit' && (
        <AuditSettingsPage
          refreshTick={refreshTick}
          server={server}
          hubUrl={hubUrl}
          darkMode={darkMode}
          onToggleDarkMode={() => setDarkMode((d) => !d)}
          onSignOut={handleSignOut}
        />
      )}
    </Layout>
  );
}

export default function PrivateCommandCenterApp() {
  return (
    <ToastProvider>
      <CommandCenterShell />
    </ToastProvider>
  );
}
