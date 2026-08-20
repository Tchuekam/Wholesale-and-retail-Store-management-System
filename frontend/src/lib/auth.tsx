import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, setToken, ApiError, onAuthError, shouldFallBackOffline } from './api';
import {
  rememberCredential,
  forgetCredential,
  tryOfflineLogin,
  tryOfflinePinLogin,
  offlineLoginMessage,
  offlineAccountEmail,
  hasCachedStaff,
  type OfflineUser,
} from './offlineAuth';
import { db, getJsonMeta, setJsonMeta, getDeviceId, META } from '../db/dexie';
import { getPairedStore, setPairedStore } from './devicePairing';
import { lockAdmin } from './adminPin';
import {
  clearSession,
  entryScreenFor,
  isOnboarded,
  markOnboarded,
  migrateLegacySession,
  readSession,
  writeSession,
  type EntryScreen,
  type StoredSession,
} from './session';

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

/**
 * The identity behind "Continue as Guest". It is an ordinary admin session in
 * every respect except that it is flagged, so Settings can offer to turn it
 * into a real account. It is only ever created by an explicit choice on the
 * welcome screen — never conjured up because no other session was found.
 */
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
  /** Where a signed-out device belongs: `/welcome` on a fresh install, else `/login`. */
  entryScreen: EntryScreen;
  checkSetupStatus: () => Promise<boolean>;
  login: (email: string, password: string) => Promise<void>;
  loginWithPin: (userId: number, pin: string) => Promise<void>;
  /** Seller entry by profile selection — no password, no admin PIN. */
  signInAsSeller: (staff: AuthUser) => Promise<void>;
  claimAdminAccount: (data: { name: string; email?: string; password?: string; pin?: string }) => Promise<void>;
  setGuestMode: () => void;
  /** Adopt a session created outside the provider (store setup). */
  adoptSession: (user: AuthUser, store?: StoreProfile | null, opts?: { offline?: boolean }) => void;
  logout: () => void;
  forgetDevice: () => void;
  refreshStore: () => Promise<void>;
  isManager: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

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
  const [entryScreen, setEntryScreen] = useState<EntryScreen>('/welcome');

  /**
   * Guards the sign-out path against a late-arriving network response. Without
   * it, a `/auth/me` or guest-session promise that resolves after the user
   * signed out would re-persist the session it just destroyed.
   */
  const sessionEpoch = useRef(0);

  const persistStore = useCallback((nextStore: StoreProfile | null) => {
    if (!nextStore) return;
    localStorage.setItem(STORE_KEY, JSON.stringify(nextStore));
    setStore(nextStore);
    setPairedStore(nextStore);
    setJsonMeta(META.storeProfile, nextStore);
  }, []);

  const persist = useCallback(
    (nextUser: AuthUser, nextStore: StoreProfile | null, opts?: { kind?: StoredSession['kind']; offline?: boolean }) => {
      const session: StoredSession = {
        kind: opts?.kind ?? (nextUser.is_guest ? 'guest' : 'account'),
        user: nextUser,
        offline: Boolean(opts?.offline),
        started_at: new Date().toISOString(),
      };
      writeSession(session);
      markOnboarded();
      setUser(nextUser);
      setEntryScreen('/login');
      persistStore(nextStore);
    },
    [persistStore]
  );

  /**
   * End the session for real.
   *
   * Sign-out used to be an alias for guest mode: it wrote the guest *admin* back
   * into storage, so the device stayed on the admin dashboard and stayed there
   * across a refresh. Now it drops the bearer token, erases the session record,
   * closes any admin unlock and returns the app to its entry screen — while
   * leaving the catalog, the sales queue, the store profile, device pairing and
   * the offline credential verifiers exactly where they were. A cashier signing
   * off must never cost the shop data, and must never cost it the ability to
   * sign back in with no network.
   */
  const logout = useCallback(() => {
    sessionEpoch.current += 1;
    setToken(null);
    clearSession();
    lockAdmin();
    setUser(null);
    setOfflineSession(false);
    setEntryScreen(entryScreenFor({ onboarded: isOnboarded(), hasStaff: hasCachedStaff() }));
  }, []);

  /** Guest mode is now a deliberate choice, so it is a sign-*in*, not a fallback. */
  const setGuestMode = useCallback(() => {
    sessionEpoch.current += 1;
    setToken(null);
    persist(GUEST_ADMIN_USER, store ?? DEFAULT_STORE, { kind: 'guest' });
    setOfflineSession(false);

    // Ask the hub for a guest token so API calls are authorized. Stamped with
    // the epoch: if the user signs out while this is in flight, it is dropped.
    const epoch = sessionEpoch.current;
    api
      .post<{ token: string; user: AuthUser; store: StoreProfile | null }>('/auth/guest-session', {}, { timeout: 3000 })
      .then((res) => {
        if (epoch !== sessionEpoch.current) return;
        if (res.token) setToken(res.token);
        if (res.user) persist({ ...res.user, is_guest: true }, res.store ?? DEFAULT_STORE, { kind: 'guest' });
      })
      .catch(() => {});
  }, [persist, store]);

  const adoptSession = useCallback(
    (nextUser: AuthUser, nextStore?: StoreProfile | null, opts?: { offline?: boolean }) => {
      sessionEpoch.current += 1;
      persist(nextUser, nextStore ?? store ?? DEFAULT_STORE, { offline: opts?.offline });
      setOfflineSession(Boolean(opts?.offline));
    },
    [persist, store]
  );

  const forgetDevice = useCallback(() => {
    forgetCredential();
    logout();
  }, [logout]);

  const checkSetupStatus = useCallback(async (): Promise<boolean> => {
    setSetupRequired(false);
    return false;
  }, []);

  // Restore the stored session. Critically, finding none means signed out — the
  // app no longer invents an admin to fill the gap.
  useEffect(() => {
    const session = migrateLegacySession() ?? readSession();
    if (session) {
      setUser(session.user);
      setOfflineSession(session.offline);
      setEntryScreen('/login');
    } else {
      setEntryScreen(entryScreenFor({ onboarded: isOnboarded(), hasStaff: hasCachedStaff() }));
    }

    const storedStore = localStorage.getItem(STORE_KEY);
    if (storedStore) {
      try {
        setStore(JSON.parse(storedStore));
      } catch {
        localStorage.removeItem(STORE_KEY);
      }
    } else {
      const paired = getPairedStore();
      if (paired) {
        setStore(paired as StoreProfile);
      } else {
        getJsonMeta<StoreProfile>(META.storeProfile).then((cached) => cached && setStore(cached));
      }
    }

    setLoading(false);
  }, []);

  /**
   * A rejected token means the session is over — sign out rather than let the
   * app sit there failing every request. This handler was written months ago and
   * never registered, which is why revoked sessions used to linger indefinitely.
   */
  useEffect(() => {
    onAuthError(() => logout());
    return () => onAuthError(null);
  }, [logout]);

  /**
   * Back-navigation must not resurrect a dead session. A normal back press is
   * already handled — `ProtectedRoute` re-evaluates and redirects. The gap is
   * bfcache: Safari and Chrome can restore a whole page, React state included,
   * with no re-render, which would put a signed-out user back on the screen they
   * left. A restored page whose storage says "signed out" is therefore reloaded.
   */
  useEffect(() => {
    function onPageShow(event: PageTransitionEvent) {
      if (!event.persisted) return;
      if (!readSession()) window.location.reload();
    }
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  const claimAdminAccount = useCallback(
    async (data: { name: string; email?: string; password?: string; pin?: string }) => {
      try {
        const res = await api.post<{ ok: boolean; token: string; user: AuthUser; store: StoreProfile | null }>(
          '/auth/claim-admin',
          data
        );
        if (res.token) setToken(res.token);
        persist(res.user, res.store ?? store ?? DEFAULT_STORE, { kind: 'account' });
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
        persist(updatedUser, store ?? DEFAULT_STORE, { kind: 'account' });
      }
    },
    [persist, store, user]
  );

  const refreshStore = useCallback(async () => {
    const epoch = sessionEpoch.current;
    try {
      const res = await api.get<{ user: AuthUser; store: StoreProfile | null }>('/auth/me');
      if (epoch !== sessionEpoch.current || !readSession()) return;
      if (res.store) persistStore(res.store);
      if (res.user) {
        const current = readSession();
        if (current) writeSession({ ...current, user: res.user });
        setUser(res.user);
      }
    } catch {
      // Offline or transient — the cached profile stays valid.
    }
  }, [persistStore]);

  const login = useCallback(
    async (email: string, password: string) => {
      const deviceId = await getDeviceId();
      try {
        const res = await api.post<{ token: string; user: AuthUser; store: StoreProfile | null }>('/auth/login', {
          email,
          password,
          device_id: deviceId,
        });
        sessionEpoch.current += 1;
        setToken(res.token);
        persist(res.user, res.store ?? DEFAULT_STORE, { kind: 'account' });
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
        sessionEpoch.current += 1;
        setToken(offline.token);
        const cachedStore = (await getJsonMeta<StoreProfile>(META.storeProfile)) ?? store ?? DEFAULT_STORE;
        persist(offline.user, cachedStore, { kind: 'account', offline: true });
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
        sessionEpoch.current += 1;
        setToken(res.token);
        persist(res.user, res.store ?? DEFAULT_STORE, { kind: 'account' });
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
        sessionEpoch.current += 1;
        setToken(offline.token);
        const cachedStore = (await getJsonMeta<StoreProfile>(META.storeProfile)) ?? store ?? DEFAULT_STORE;
        persist(offline.user, cachedStore, { kind: 'account', offline: true });
        setOfflineSession(true);
      }
    },
    [persist, store]
  );

  /**
   * Open the till for a seller who tapped their own profile.
   *
   * This is the lightweight identity the POS model calls for: a cashier proves
   * who they are by being the person standing at the till, and the shop's
   * protection is that a seller session can reach the till and nothing else.
   * Anything that changes the shop is behind the Admin PIN regardless of role.
   *
   * The hub issues a seller-scoped token when it can (so sales carry a real
   * seller id and the entry is audited); with no hub, the same session is
   * created locally, because a till that stops selling when the network drops
   * is the failure this whole product exists to avoid.
   */
  const signInAsSeller = useCallback(
    async (staff: AuthUser) => {
      if (staff.role !== 'seller') {
        throw new ApiError('Only cashier accounts can open the till without a PIN.', 403);
      }
      const deviceId = await getDeviceId();
      try {
        const res = await api.post<{ token: string; user: AuthUser; store: StoreProfile | null }>(
          '/auth/seller-session',
          { user_id: staff.id, device_id: deviceId },
          { timeout: 5000 }
        );
        sessionEpoch.current += 1;
        setToken(res.token);
        persist(res.user, res.store ?? store ?? DEFAULT_STORE, { kind: 'account' });
        setOfflineSession(false);
        await db.meta.delete(META.cart);
        return;
      } catch (err) {
        // Fall back to a local session when the hub cannot answer, which covers
        // two cases that look different but mean the same thing to a cashier:
        //
        //   - the hub is unreachable (no network, no hub, phone-only shop);
        //   - the hub is reachable but older than this app and has never heard
        //     of /auth/seller-session. The APK and the hub update on separate
        //     schedules, so a new phone talking to a not-yet-updated hub is a
        //     normal state during a rollout, not an error the cashier can act on.
        //
        // A hub that answers deliberately is surfaced, never swallowed: 403 both
        // for a shop that turned open seller entry off and for a cashier who was
        // removed, 429 for a device being swept. See shouldFallBackOffline.
        if (!shouldFallBackOffline(err)) throw err;

        const localToken = `offline_jwt_${btoa(
          JSON.stringify({ id: staff.id, store_id: staff.store_id ?? 1, role: 'seller', email: staff.email, offline: true })
        )}`;
        sessionEpoch.current += 1;
        setToken(localToken);
        const cachedStore = (await getJsonMeta<StoreProfile>(META.storeProfile)) ?? store ?? DEFAULT_STORE;
        persist({ ...staff, is_guest: false }, cachedStore, { kind: 'account', offline: true });
        setOfflineSession(true);
        await db.meta.delete(META.cart);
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
      entryScreen,
      checkSetupStatus,
      login,
      loginWithPin,
      signInAsSeller,
      claimAdminAccount,
      setGuestMode,
      adoptSession,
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
      entryScreen,
      checkSetupStatus,
      login,
      loginWithPin,
      signInAsSeller,
      claimAdminAccount,
      setGuestMode,
      adoptSession,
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
