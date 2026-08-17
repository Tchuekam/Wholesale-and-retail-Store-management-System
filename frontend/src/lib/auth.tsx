import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, setToken, ApiError, onAuthError } from './api';
import {
  rememberCredential,
  forgetCredential,
  tryOfflineLogin,
  tryOfflinePinLogin,
  offlineLoginMessage,
  offlineAccountEmail,
  cacheStaffList,
  getCachedStaffList,
  type OfflineUser,
} from './offlineAuth';
import { db, getJsonMeta, setJsonMeta, getDeviceId, META } from '../db/dexie';
import { getPairedStore, setPairedStore } from './devicePairing';

export type Role = 'admin' | 'manager' | 'seller';
export type AuthUser = OfflineUser;

export interface StoreProfile {
  id: number;
  name: string;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  currency: string;
  receipt_footer?: string | null;
  momo_number?: string | null;
  om_number?: string | null;
  logo_url?: string | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  store: StoreProfile | null;
  loading: boolean;
  offlineSession: boolean;
  setupRequired: boolean;
  checkSetupStatus: () => Promise<boolean>;
  login: (email: string, password: string) => Promise<void>;
  loginWithPin: (userId: number, pin: string) => Promise<void>;
  logout: () => void;
  forgetDevice: () => void;
  refreshStore: () => Promise<void>;
  isManager: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const USER_KEY = 'auth_user';
const STORE_KEY = 'auth_store';

const DEFAULT_STORE: StoreProfile = {
  id: 1,
  name: 'Supermarket',
  address: null,
  phone: null,
  email: null,
  currency: 'XAF',
  receipt_footer: null,
};

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [store, setStore] = useState<StoreProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [offlineSession, setOfflineSession] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);

  const logout = useCallback(() => {
    setToken(null);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(STORE_KEY);
    setUser(null);
    setStore(null);
    setOfflineSession(false);
  }, []);

  const forgetDevice = useCallback(() => {
    forgetCredential();
    logout();
  }, [logout]);

  const checkSetupStatus = useCallback(async (): Promise<boolean> => {
    try {
      const res = await api.get<{ setup_required: boolean }>('/setup/status', { timeout: 3000 });
      setSetupRequired(Boolean(res.setup_required));
      return Boolean(res.setup_required);
    } catch {
      const cachedStore = await getJsonMeta(META.storeProfile);
      const cachedStaff = getCachedStaffList();
      const needsLocalSetup = !cachedStore && cachedStaff.length === 0;
      setSetupRequired(needsLocalSetup);
      return needsLocalSetup;
    }
  }, []);

  // Restore the previous session immediately — the app must open without a network round-trip.
  useEffect(() => {
    const storedUser = localStorage.getItem(USER_KEY);
    const storedStore = localStorage.getItem(STORE_KEY);
    if (storedUser) {
      try {
        setUser(JSON.parse(storedUser));
      } catch {
        localStorage.removeItem(USER_KEY);
      }
    }
    if (storedStore) {
      try {
        setStore(JSON.parse(storedStore));
      } catch {
        localStorage.removeItem(STORE_KEY);
      }
    } else {
      const paired = getPairedStore();
      if (paired) {
        setStore(paired);
      } else {
        getJsonMeta<StoreProfile>(META.storeProfile).then((cached) => cached && setStore(cached));
      }
    }
    setLoading(false);
    checkSetupStatus();
  }, [checkSetupStatus]);

  useEffect(() => {
    onAuthError(() => {
      if (navigator.onLine) logout();
    });
    return () => onAuthError(null);
  }, [logout]);

  const persist = useCallback((nextUser: AuthUser, nextStore: StoreProfile | null) => {
    localStorage.setItem(USER_KEY, JSON.stringify(nextUser));
    setUser(nextUser);
    if (nextStore) {
      localStorage.setItem(STORE_KEY, JSON.stringify(nextStore));
      setStore(nextStore);
      setPairedStore(nextStore);
      setJsonMeta(META.storeProfile, nextStore);
    }
  }, []);

  const refreshStore = useCallback(async () => {
    try {
      const res = await api.get<{ user: AuthUser; store: StoreProfile | null }>('/auth/me');
      if (res.store) {
        localStorage.setItem(STORE_KEY, JSON.stringify(res.store));
        setStore(res.store);
        setJsonMeta(META.storeProfile, res.store);
      }
      if (res.user) {
        localStorage.setItem(USER_KEY, JSON.stringify(res.user));
        setUser(res.user);
      }
    } catch {
      // Offline or transient — the cached profile stays valid.
    }
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const deviceId = await getDeviceId();
      try {
        const res = await api.post<{ token: string; user: AuthUser; store: StoreProfile | null }>('/auth/login', {
          email,
          password,
          device_id: deviceId,
        });
        setToken(res.token);
        persist(res.user, res.store ?? DEFAULT_STORE);
        setOfflineSession(false);
        await rememberCredential(email, password, res.token, res.user, false);
        await db.meta.delete(META.cart);
        return;
      } catch (err) {
        const unreachable = err instanceof ApiError && err.offline;
        if (!unreachable) throw err;

        // Server unreachable — fall back to offline credential
        const offline = await tryOfflineLogin(email, password);
        if (!offline.ok) {
          throw new ApiError(offlineLoginMessage(offline.reason), 0, true);
        }
        setToken(offline.token);
        const cachedStore = (await getJsonMeta<StoreProfile>(META.storeProfile)) ?? store ?? DEFAULT_STORE;
        persist(offline.user, cachedStore);
        setOfflineSession(true);
      }
    },
    [persist, store]
  );

  const loginWithPin = useCallback(
    async (userId: number, pin: string) => {
      const deviceId = await getDeviceId();
      try {
        const res = await api.post<{ token: string; user: AuthUser; store: StoreProfile | null }>('/auth/pin-login', {
          user_id: userId,
          pin,
          device_id: deviceId,
        });
        setToken(res.token);
        persist(res.user, res.store ?? DEFAULT_STORE);
        setOfflineSession(false);
        await rememberCredential(res.user.email, pin, res.token, res.user, true);
        await db.meta.delete(META.cart);
        return;
      } catch (err) {
        const unreachable = err instanceof ApiError && err.offline;
        if (!unreachable) throw err;

        // Server unreachable — fall back to offline PIN verification
        const offline = await tryOfflinePinLogin(userId, pin);
        if (!offline.ok) {
          throw new ApiError(offlineLoginMessage(offline.reason, offline.lockoutSeconds), 0, true);
        }
        setToken(offline.token);
        const cachedStore = (await getJsonMeta<StoreProfile>(META.storeProfile)) ?? store ?? DEFAULT_STORE;
        persist(offline.user, cachedStore);
        setOfflineSession(true);
      }
    },
    [persist, store]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      store: store ?? DEFAULT_STORE,
      loading,
      offlineSession,
      setupRequired,
      checkSetupStatus,
      login,
      loginWithPin,
      logout,
      forgetDevice,
      refreshStore,
      isManager: user?.role === 'admin' || user?.role === 'manager',
    }),
    [user, store, loading, offlineSession, setupRequired, checkSetupStatus, login, loginWithPin, logout, forgetDevice, refreshStore]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export { ApiError, offlineAccountEmail };
