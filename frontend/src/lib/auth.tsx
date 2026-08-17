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

export const GUEST_ADMIN_USER: AuthUser = {
  id: 1,
  store_id: 1,
  role: 'admin',
  name: 'Administrateur',
  email: 'admin@store.local',
  max_discount_percent: 100,
  is_guest: true,
  has_password: false,
  has_pin: false,
};

interface AuthContextValue {
  user: AuthUser | null;
  store: StoreProfile | null;
  loading: boolean;
  offlineSession: boolean;
  setupRequired: boolean;
  checkSetupStatus: () => Promise<boolean>;
  login: (email: string, password: string) => Promise<void>;
  loginWithPin: (userId: number, pin: string) => Promise<void>;
  claimAdminAccount: (data: { name: string; email?: string; password?: string; pin?: string }) => Promise<void>;
  setGuestMode: () => void;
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
  const [user, setUser] = useState<AuthUser | null>(GUEST_ADMIN_USER);
  const [store, setStore] = useState<StoreProfile | null>(DEFAULT_STORE);
  const [loading, setLoading] = useState(true);
  const [offlineSession, setOfflineSession] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);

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

  const logout = useCallback(() => {
    setToken(null);
    persist(GUEST_ADMIN_USER, store ?? DEFAULT_STORE);
    setOfflineSession(false);
  }, [persist, store]);

  const setGuestMode = useCallback(() => {
    setToken(null);
    persist(GUEST_ADMIN_USER, store ?? DEFAULT_STORE);
    setOfflineSession(false);
  }, [persist, store]);

  const forgetDevice = useCallback(() => {
    forgetCredential();
    logout();
  }, [logout]);

  const checkSetupStatus = useCallback(async (): Promise<boolean> => {
    setSetupRequired(false);
    return false;
  }, []);

  // Restore session or initialize guest admin session immediately
  useEffect(() => {
    const storedUser = localStorage.getItem(USER_KEY);
    const storedStore = localStorage.getItem(STORE_KEY);
    let currentUser: AuthUser = GUEST_ADMIN_USER;

    if (storedUser) {
      try {
        currentUser = JSON.parse(storedUser);
        setUser(currentUser);
      } catch {
        localStorage.removeItem(USER_KEY);
      }
    } else {
      setUser(GUEST_ADMIN_USER);
      localStorage.setItem(USER_KEY, JSON.stringify(GUEST_ADMIN_USER));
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

    // If guest admin, request a guest session token in background so API requests are authorized
    if (currentUser.is_guest || currentUser.email === 'admin@store.local') {
      api
        .post<{ token: string; user: AuthUser; store: StoreProfile | null }>('/auth/guest-session', {}, { timeout: 3000 })
        .then((res) => {
          if (res.token) setToken(res.token);
          if (res.user) persist(res.user, res.store ?? DEFAULT_STORE);
        })
        .catch(() => {});
    }
  }, [persist]);

  const claimAdminAccount = useCallback(
    async (data: { name: string; email?: string; password?: string; pin?: string }) => {
      try {
        const res = await api.post<{ ok: boolean; token: string; user: AuthUser; store: StoreProfile | null }>(
          '/auth/claim-admin',
          data
        );
        if (res.token) setToken(res.token);
        persist(res.user, res.store ?? store ?? DEFAULT_STORE);
        if (data.password) {
          await rememberCredential(res.user.email, data.password, res.token, res.user, false);
        } else if (data.pin) {
          await rememberCredential(res.user.email, data.pin, res.token, res.user, true);
        }
      } catch (err: any) {
        const unreachable = err instanceof ApiError && err.offline;
        if (!unreachable && err.status) throw err;

        // Offline update fallback
        const updatedUser: AuthUser = {
          ...(user || GUEST_ADMIN_USER),
          name: data.name.trim(),
          email: data.email?.trim() || user?.email || 'admin@store.local',
          is_guest: false,
          has_password: Boolean(data.password && data.password.trim().length > 0),
          has_pin: Boolean(data.pin && data.pin.trim().length > 0),
        };
        persist(updatedUser, store ?? DEFAULT_STORE);
      }
    },
    [persist, store, user]
  );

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
      claimAdminAccount,
      setGuestMode,
      logout,
      forgetDevice,
      refreshStore,
      isManager: user?.role === 'admin' || user?.role === 'manager',
    }),
    [
      user,
      store,
      loading,
      offlineSession,
      setupRequired,
      checkSetupStatus,
      login,
      loginWithPin,
      claimAdminAccount,
      setGuestMode,
      logout,
      forgetDevice,
      refreshStore,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export { ApiError, offlineAccountEmail };
