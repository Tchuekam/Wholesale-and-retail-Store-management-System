import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, setToken, ApiError, onAuthError } from './api';
import {
  rememberCredential,
  forgetCredential,
  tryOfflineLogin,
  offlineLoginMessage,
  offlineAccountEmail,
  type OfflineUser,
} from './offlineAuth';
import { db, getJsonMeta, setJsonMeta, META } from '../db/dexie';

export type Role = 'admin' | 'manager' | 'seller';
export type AuthUser = OfflineUser;

export interface StoreProfile {
  id: number;
  name: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  currency: string;
  receipt_footer: string | null;
  momo_number?: string | null;
  om_number?: string | null;
  logo_url?: string | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  store: StoreProfile | null;
  loading: boolean;
  /** True when the session was restored from the device rather than the server. */
  offlineSession: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  /** Signs out and also removes this device's ability to sign in offline. */
  forgetDevice: () => void;
  /** Re-reads the store profile from the server after Settings changes it. */
  refreshStore: () => Promise<void>;
  /** Admins and managers share operational access; sellers do not. */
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

  /**
   * Ends the session but deliberately keeps the offline credential. A seller who
   * signs out at closing time must still be able to sign in next morning with the
   * internet down — and they still need the correct password to do it. The
   * credential is replaced when someone else signs in, and expires on its own.
   */
  const logout = useCallback(() => {
    setToken(null);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(STORE_KEY);
    setUser(null);
    setStore(null);
    setOfflineSession(false);
  }, []);

  /** Full wipe, for handing the device to someone else or losing it. */
  const forgetDevice = useCallback(() => {
    forgetCredential();
    logout();
  }, [logout]);

  // Restore the previous session immediately — the app must open without a
  // network round-trip.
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
      getJsonMeta<StoreProfile>(META.storeProfile).then((cached) => cached && setStore(cached));
    }
    setLoading(false);
  }, []);

  // A revoked or expired token should sign the user out rather than leave the
  // app failing silently in the background.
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
      try {
        const res = await api.post<{ token: string; user: AuthUser; store: StoreProfile | null }>('/auth/login', {
          email,
          password,
        });
        setToken(res.token);
        persist(res.user, res.store ?? DEFAULT_STORE);
        setOfflineSession(false);
        await rememberCredential(email, password, res.token, res.user);

        // A different person signing in on this till must not inherit the
        // previous user's half-finished cart.
        await db.meta.delete(META.cart);
        return;
      } catch (err) {
        const unreachable = err instanceof ApiError && err.offline;
        if (!unreachable) throw err;

        // Server unreachable — fall back to the credential saved on this device.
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

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      store: store ?? DEFAULT_STORE,
      loading,
      offlineSession,
      login,
      logout,
      forgetDevice,
      refreshStore,
      isManager: user?.role === 'admin' || user?.role === 'manager',
    }),
    [user, store, loading, offlineSession, login, logout, forgetDevice, refreshStore]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export { ApiError, offlineAccountEmail };
