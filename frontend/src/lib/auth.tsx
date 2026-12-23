import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, setToken, ApiError, onAuthError, onTokenRefresh, shouldFallBackOffline } from './api';
import { getApiBase } from './serverUrl';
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
import {
  db,
  getJsonMeta,
  setJsonMeta,
  getDeviceId,
  getPendingSyncCount,
  clearStoreCacheForSwitch,
  META,
} from '../db/dexie';
import { getDeviceToken, getPairedStore, setPairedStore } from './devicePairing';
import { lockAdmin, setAdminPin } from './adminPin';
import {
  clearSession,
  entryScreenFor,
  isOnboarded,
  markOnboarded,
  migrateLegacySession,
  readSession,
  SESSION_KEY,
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

export interface StoreSummary extends StoreProfile {
  role: 'admin' | 'manager';
  status?: 'active' | 'suspended';
  plan?: string;
  is_current: boolean;
}

export interface GoogleProfile {
  name: string;
  email: string;
  picture: string | null;
}

export type GoogleAuthResult =
  | { status: 'signed_in' }
  | { status: 'needs_store'; onboarding_token: string; profile: GoogleProfile };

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
  stores: StoreSummary[];
  loading: boolean;
  offlineSession: boolean;
  setupRequired: boolean;
  /** Where a signed-out device belongs: `/welcome` on a fresh install, else `/login`. */
  entryScreen: EntryScreen;
  checkSetupStatus: () => Promise<boolean>;
  login: (email: string, password: string) => Promise<void>;
  /**
   * PIN sign-in. Accepts an email as well as a numeric id, because the
   * emergency accounts are identified by address — they are not in the staff
   * list, so there is no card to tap and no id to carry.
   */
  loginWithPin: (userIdOrEmail: number | string, pin: string) => Promise<void>;
  /** Seller entry by profile selection — no password, no admin PIN. */
  signInAsSeller: (staff: AuthUser) => Promise<void>;
  /** Sign in or begin store sign-up with a Google Identity Services ID token. */
  signInWithGoogle: (idToken: string) => Promise<GoogleAuthResult>;
  /** Finish first-time Google sign-up by creating the owner's first store. */
  completeGoogleSignup: (data: {
    onboarding_token: string;
    store_name: string;
    currency: string;
    phone?: string;
    address?: string;
    pin?: string;
  }) => Promise<void>;
  /** Link a Google account to the currently signed-in owner/manager account. */
  linkGoogleAccount: (idToken: string) => Promise<void>;
  /** Disconnect Google from the signed-in account (requires password or PIN set). */
  unlinkGoogleAccount: () => Promise<void>;
  /** Create an additional store owned by the signed-in account and switch to it. */
  createStore: (data: {
    name: string;
    currency: string;
    phone?: string;
    address?: string;
  }) => Promise<void>;
  /** Switch active store for multi-store owners/managers. */
  switchStore: (storeId: number) => Promise<void>;
  /** Refresh accessible stores list from the server. */
  refreshStores: () => Promise<void>;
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
const STORES_KEY = 'magida_user_stores';

// Used until the real store profile is known. The empty name lets every screen
// fall back to its own wording instead of showing a made-up shop name.
const DEFAULT_STORE: StoreProfile = {
  id: 1,
  name: '',
  address: null,
  phone: null,
  email: null,
  currency: 'XAF',
  receipt_footer: null,
};

/**
 * Best-effort server-side token revocation on sign-out so a stolen or lingering
 * JWT cannot be replayed after the user explicitly signs out. Never blocks
 * local sign-out if the hub is unreachable.
 */
function revokeServerToken(token: string | null) {
  if (!token || token.startsWith('offline_jwt_')) return;
  try {
    void fetch(`${getApiBase()}/auth/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      keepalive: true,
    }).catch(() => {});
  } catch {}
}

/** Decode the `exp` claim of a standard JWT without relying on external libs. */
function decodeJwtExpMs(token: string | null): number | null {
  if (!token || token.startsWith('offline_jwt_')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    if (typeof payload?.exp === 'number') {
      return payload.exp * 1000;
    }
  } catch {}
  return null;
}

function isJwtExpired(token: string | null): boolean {
  const expMs = decodeJwtExpMs(token);
  return expMs !== null && expMs <= Date.now();
}

function shouldProactivelyRefresh(token: string | null, role?: Role): boolean {
  const expMs = decodeJwtExpMs(token);
  if (expMs === null) return false;
  const remaining = expMs - Date.now();
  if (remaining <= 0) return false;
  // Seller tokens last 12h: rotate when < 4h remain. Admin/manager tokens last 30d: rotate when < 5d remain.
  const thresholdMs = role === 'seller' ? 4 * 60 * 60 * 1000 : 5 * 24 * 60 * 60 * 1000;
  return remaining < thresholdMs;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [store, setStore] = useState<StoreProfile | null>(null);
  const [stores, setStores] = useState<StoreSummary[]>(() => {
    try {
      const raw = localStorage.getItem(STORES_KEY);
      return raw ? (JSON.parse(raw) as StoreSummary[]) : [];
    } catch {
      return [];
    }
  });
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
    const serialized = JSON.stringify(nextStore);
    localStorage.setItem(STORE_KEY, serialized);
    // `/auth/me` returns an equal profile almost every time. Keeping the same
    // object stops every screen and effect that depends on it from re-running.
    setStore((prev) => (prev && JSON.stringify(prev) === serialized ? prev : nextStore));
    // Only sync paired-device store metadata when this device actually holds a
    // device token for the same store, never overwriting pairing state on login.
    const paired = getPairedStore();
    if (getDeviceToken() && (!paired || Number(paired.id) === Number(nextStore.id))) {
      setPairedStore(nextStore);
    }
    setJsonMeta(META.storeProfile, nextStore);
  }, []);

  /**
   * Guard cross-store logins: if this device already holds cached data for a
   * different store, refuse to switch while unsynced sales/outbox items remain
   * (fail closed), and wipe old-store tables/credentials once safe.
   */
  const prepareStoreTransition = useCallback(
    async (nextStoreId: number | null | undefined) => {
      if (!nextStoreId) return;
      let previousStoreId: number | null = store?.id ?? null;
      if (!previousStoreId) {
        try {
          const raw = localStorage.getItem(STORE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed?.id) previousStoreId = Number(parsed.id);
          }
        } catch {}
      }
      if (!previousStoreId) {
        const cachedMeta = await getJsonMeta<StoreProfile>(META.storeProfile).catch(() => null);
        if (cachedMeta?.id) previousStoreId = Number(cachedMeta.id);
      }
      if (previousStoreId && Number(previousStoreId) !== Number(nextStoreId)) {
        const pending = await getPendingSyncCount();
        if (pending > 0) {
          throw new ApiError(`PENDING_SYNC:${pending}`, 409, false);
        }
        await clearStoreCacheForSwitch();
      }
    },
    [store?.id]
  );

  const persistStores = useCallback((nextStores: StoreSummary[] | undefined) => {
    if (!Array.isArray(nextStores)) return;
    try {
      localStorage.setItem(STORES_KEY, JSON.stringify(nextStores));
    } catch {}
    setStores((prev) =>
      JSON.stringify(prev) === JSON.stringify(nextStores) ? prev : nextStores
    );
  }, []);

  /** Same idea for the user: a refreshed but unchanged profile keeps its identity. */
  const updateUser = useCallback((nextUser: AuthUser) => {
    const serialized = JSON.stringify(nextUser);
    setUser((prev) => (prev && JSON.stringify(prev) === serialized ? prev : nextUser));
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
      updateUser(nextUser);
      setEntryScreen('/login');
      persistStore(nextStore);
    },
    [persistStore, updateUser]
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
    revokeServerToken(localStorage.getItem('auth_token'));
    setToken(null);
    clearSession();
    lockAdmin();
    try {
      localStorage.removeItem(STORES_KEY);
    } catch {}
    setUser(null);
    setStores([]);
    setOfflineSession(false);
    setEntryScreen(entryScreenFor({ onboarded: isOnboarded(), hasStaff: hasCachedStaff() }));
  }, []);

  /**
   * Make sure a guest session actually holds an API token.
   *
   * A session and its bearer token are two different things with two different
   * lifetimes, and conflating them is what broke the hub screens: sign-in state
   * was made durable in localStorage while token acquisition stayed a one-shot,
   * best-effort call. A device could then sit there looking perfectly signed in
   * — sidebar, name, role, "Synced" — while every server-backed screen answered
   * `401 No token provided`, with nothing anywhere that would ever try again.
   *
   * Three ordinary things put a device in that state:
   *
   *   - upgrading from a build whose session predates this one, so the session
   *     is restored but no token was ever minted for it;
   *   - the single guest-session call timing out or failing, since the session
   *     is persisted before the request and the failure was swallowed;
   *   - the token simply expiring.
   *
   * None of them were recoverable, and none of them looked like an auth problem:
   * the API client only reports a 401 upward when it actually sent a token
   * (`res.status === 401 && token`), so with no token there was no sign-out and
   * no prompt — just a dead screen.
   *
   * Only guest sessions can re-mint themselves; that is the whole point of the
   * guest endpoint. A real account has a credential behind it, so a missing
   * token there is a sign-in, not a refresh.
   */
  const ensureGuestToken = useCallback(
    async (opts?: { force?: boolean }): Promise<boolean> => {
      const current = readSession();
      if (!current || current.kind !== 'guest') return false;
      if (current.offline) return false; // synthetic local token; the hub is not involved
      if (!opts?.force && localStorage.getItem('auth_token')) return true;

      const epoch = sessionEpoch.current;
      try {
        const res = await api.post<{ token: string; user: AuthUser; store: StoreProfile | null }>(
          '/auth/guest-session',
          {},
          // noRetry: this IS the refresh. Letting it refresh on its own 401 would
          // recurse.
          { timeout: 8000, noRetry: true }
        );
        // The session may have ended while this was in flight.
        if (epoch !== sessionEpoch.current || !readSession()) return false;
        if (!res.token) return false;
        setToken(res.token);
        if (res.user) persist({ ...res.user, is_guest: true }, res.store ?? store ?? DEFAULT_STORE, { kind: 'guest' });
        return true;
      } catch (err) {
        // If the Hub explicitly rejected guest access with 403 (store has already
        // been claimed by an owner), terminate the invalid guest session cleanly
        // instead of leaving the user stuck on broken 401/403 screens.
        if (err instanceof ApiError && err.status === 403 && epoch === sessionEpoch.current) {
          setToken(null);
          clearSession();
          lockAdmin();
          setUser(null);
          setOfflineSession(false);
          setEntryScreen('/login');
        }
        return false;
      }
    },
    [persist, store]
  );

  /**
   * Proactively rotate a valid staff/admin JWT before expiry via `/auth/refresh`
   * so cashiers and managers are never signed out mid-shift.
   */
  const refreshAccountToken = useCallback(
    async (opts?: { force?: boolean }): Promise<boolean> => {
      const current = readSession();
      if (!current || current.kind !== 'account' || current.offline) return false;
      const token = localStorage.getItem('auth_token');
      if (!token || token.startsWith('offline_jwt_') || isJwtExpired(token)) return false;
      if (!opts?.force && !shouldProactivelyRefresh(token, current.user.role)) return true;

      const epoch = sessionEpoch.current;
      try {
        const res = await api.post<{ token: string; user: AuthUser; store: StoreProfile | null }>(
          '/auth/refresh',
          {},
          { timeout: 8000, noRetry: true }
        );
        if (epoch !== sessionEpoch.current || !readSession()) return false;
        if (!res?.token) return false;
        setToken(res.token);
        if (res.user) {
          persist(res.user, res.store ?? store ?? DEFAULT_STORE, { kind: 'account', offline: false });
          setOfflineSession(false);
        }
        return true;
      } catch {
        return false;
      }
    },
    [persist, store]
  );

  /**
   * When a cashier opened the till offline (carrying a synthetic `offline_jwt_*`)
   * and the Store Hub later becomes reachable, upgrade transparently via
   * `/auth/seller-session` so queued sales can flush automatically without
   * forcing a manual re-login.
   */
  const upgradeOfflineSellerSession = useCallback(async (): Promise<boolean> => {
    const current = readSession();
    if (!current || current.kind !== 'account' || !current.offline || current.user.role !== 'seller') {
      return false;
    }
    const epoch = sessionEpoch.current;
    try {
      const deviceId = await getDeviceId();
      const res = await api.post<{ token: string; user: AuthUser; store: StoreProfile | null }>(
        '/auth/seller-session',
        { user_id: current.user.id, device_id: deviceId },
        { timeout: 5000, noRetry: true }
      );
      if (epoch !== sessionEpoch.current || !readSession()) return false;
      if (!res?.token) return false;
      setToken(res.token);
      persist(res.user, res.store ?? store ?? DEFAULT_STORE, { kind: 'account', offline: false });
      setOfflineSession(false);
      return true;
    } catch {
      return false;
    }
  }, [persist, store]);

  /** Guest mode is now a deliberate choice, so it is a sign-*in*, not a fallback. */
  const setGuestMode = useCallback(() => {
    sessionEpoch.current += 1;
    setToken(null);
    persist(GUEST_ADMIN_USER, store ?? DEFAULT_STORE, { kind: 'guest' });
    setOfflineSession(false);
    void ensureGuestToken({ force: true });
  }, [persist, store, ensureGuestToken]);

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
    const storedToken = localStorage.getItem('auth_token');
    if (session && session.kind === 'account' && !session.offline && storedToken && isJwtExpired(storedToken)) {
      // An explicitly expired JWT must not be resurrected across reloads.
      setToken(null);
      clearSession();
      lockAdmin();
      setEntryScreen(entryScreenFor({ onboarded: isOnboarded(), hasStaff: hasCachedStaff() }));
    } else if (session) {
      setUser(session.user);
      setOfflineSession(session.offline);
      setEntryScreen('/login');
      // A restored guest session may have no token — see ensureGuestToken.
      void ensureGuestToken();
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
    onAuthError(() => {
      // A guest's token expiring is not a reason to throw them out — the guest
      // endpoint exists precisely so the device can mint another. Anyone with a
      // real credential does need to sign in again.
      const current = readSession();
      if (current?.offline) {
        // Offline sessions carry a synthetic local token (`offline_jwt_*`);
        // background requests failing 401 when the hub appears must not kick an
        // offline cashier off the till.
        return;
      }
      if (current?.kind === 'guest' && !current.offline) {
        setToken(null);
        void ensureGuestToken({ force: true });
        return;
      }
      logout();
    });
    // One retry path for every screen: a request that comes back unauthorized
    // asks for a token and replays itself, instead of each page inventing its
    // own recovery (or, as before, having none).
    onTokenRefresh(() => ensureGuestToken({ force: true }));
    return () => {
      onAuthError(null);
      onTokenRefresh(null);
    };
  }, [logout, ensureGuestToken]);

  /**
   * Retry token acquisition when the hub comes back.
   *
   * The original failure was permanent because nothing ever retried: a shop that
   * opened the app before starting its hub stayed unauthorized until someone
   * thought to clear their browser storage.
   */
  useEffect(() => {
    function onOnline() {
      void ensureGuestToken();
    }
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [ensureGuestToken]);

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
      const trimmedPassword = data.password?.trim() || '';
      const trimmedPin = data.pin?.trim() || '';
      try {
        const res = await api.post<{ ok: boolean; token: string; user: AuthUser; store: StoreProfile | null }>(
          '/auth/claim-admin',
          data
        );
        if (res.token) setToken(res.token);
        persist(res.user, res.store ?? store ?? DEFAULT_STORE, { kind: 'account' });
        if (trimmedPassword) {
          await rememberCredential(res.user.email, trimmedPassword, res.token, res.user, false);
        }
        if (trimmedPin) {
          await rememberCredential(res.user.email, trimmedPin, res.token, res.user, true);
          await setAdminPin(trimmedPin).catch(() => {});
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
          has_password: Boolean(trimmedPassword) || Boolean(user?.has_password),
          has_pin: Boolean(trimmedPin) || Boolean(user?.has_pin),
        };
        const activeToken =
          localStorage.getItem('auth_token') ||
          `offline_jwt_${btoa(JSON.stringify({ id: updatedUser.id, role: updatedUser.role, email: updatedUser.email, offline: true }))}`;
        persist(updatedUser, store ?? DEFAULT_STORE, { kind: 'account', offline: true });
        if (trimmedPassword) {
          await rememberCredential(updatedUser.email, trimmedPassword, activeToken, updatedUser, false);
        }
        if (trimmedPin) {
          await rememberCredential(updatedUser.email, trimmedPin, activeToken, updatedUser, true);
          await setAdminPin(trimmedPin).catch(() => {});
        }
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
        updateUser(res.user);
      }
    } catch {
      // Offline or transient — re-read local cached profile in case Settings edited it offline.
      try {
        const localRaw = localStorage.getItem(STORE_KEY);
        const localParsed = localRaw ? (JSON.parse(localRaw) as StoreProfile) : await getJsonMeta<StoreProfile>(META.storeProfile);
        if (localParsed && epoch === sessionEpoch.current && readSession()) {
          persistStore(localParsed);
        }
      } catch {}
    }
  }, [persistStore, updateUser]);

  const refreshStores = useCallback(async () => {
    const current = readSession();
    if (!current || current.kind !== 'account' || current.offline || current.user.role === 'seller') {
      return;
    }
    const epoch = sessionEpoch.current;
    try {
      const res = await api.get<{ stores: StoreSummary[] }>('/auth/stores', { timeout: 6000, noRetry: true });
      if (epoch !== sessionEpoch.current || !readSession()) return;
      if (Array.isArray(res?.stores)) {
        persistStores(res.stores);
      }
    } catch {
      // Offline or transient — keep cached store list.
    }
  }, [persistStores]);

  // Keep the multi-store switcher list populated whenever an online owner/manager session boots.
  useEffect(() => {
    if (user && !user.is_guest && user.role !== 'seller' && !offlineSession) {
      void refreshStores();
    }
  }, [user?.id, user?.store_id, user?.is_guest, user?.role, offlineSession, refreshStores]);

  // The session checks below run from listeners registered once. They reach the
  // current callbacks through this ref: when the effect depended on them, each
  // check stored a fresh profile, which re-created the callbacks, which re-ran
  // the effect and started the next check — thousands of /auth/me requests a
  // minute, each one also restarting sync and the heartbeat.
  const sessionChecks = useRef({ refreshStore, refreshAccountToken, upgradeOfflineSellerSession });
  useEffect(() => {
    sessionChecks.current = { refreshStore, refreshAccountToken, upgradeOfflineSellerSession };
  }, [refreshStore, refreshAccountToken, upgradeOfflineSellerSession]);

  // Verify restored online account sessions against the hub so server-side
  // revocations, deactivations, or role changes take effect immediately, and
  // proactively rotate valid JWTs before they expire mid-shift.
  useEffect(() => {
    const checkActiveSession = () => {
      const { refreshStore, refreshAccountToken, upgradeOfflineSellerSession } = sessionChecks.current;
      const active = readSession();
      if (!active || active.kind !== 'account') return;
      if (active.offline) {
        if (active.user.role === 'seller') void upgradeOfflineSellerSession();
        return;
      }
      void refreshAccountToken().finally(() => {
        void refreshStore();
      });
    };

    checkActiveSession();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkActiveSession();
      }
    };
    const intervalId = setInterval(() => {
      const { refreshAccountToken, upgradeOfflineSellerSession } = sessionChecks.current;
      const active = readSession();
      if (active?.kind === 'account') {
        if (active.offline && active.user.role === 'seller') {
          void upgradeOfflineSellerSession();
        } else if (!active.offline) {
          void refreshAccountToken();
        }
      }
    }, 15 * 60 * 1000);

    window.addEventListener('online', checkActiveSession);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(intervalId);
      window.removeEventListener('online', checkActiveSession);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Synchronize sign-out and account switching across browser tabs.
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== null && event.key !== SESSION_KEY) return;
      const next = readSession();
      if (!next) {
        sessionEpoch.current += 1;
        lockAdmin();
        setUser(null);
        setOfflineSession(false);
        setEntryScreen(entryScreenFor({ onboarded: isOnboarded(), hasStaff: hasCachedStaff() }));
      } else {
        setUser(next.user);
        setOfflineSession(next.offline);
      }
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const deviceId = await getDeviceId();
      try {
        const res = await api.post<{ token: string; user: AuthUser; store: StoreProfile | null; stores?: StoreSummary[] }>('/auth/login', {
          email,
          password,
          device_id: deviceId,
        });
        await prepareStoreTransition(res.store?.id ?? res.user.store_id);
        sessionEpoch.current += 1;
        setToken(res.token);
        persist(res.user, res.store ?? DEFAULT_STORE, { kind: 'account' });
        if (res.stores) persistStores(res.stores);
        setOfflineSession(false);
        await rememberCredential(email, password, res.token, res.user, false);
        await db.meta.delete(META.cart);
        await db.meta.delete(META.permissions).catch(() => {});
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
    [persist, persistStores, prepareStoreTransition, store]
  );

  const loginWithPin = useCallback(
    async (userIdOrEmail: number | string, pin: string) => {
      const deviceId = await getDeviceId();
      const byEmail = typeof userIdOrEmail === 'string' && userIdOrEmail.includes('@');
      try {
        const res = await api.post<{ token: string; user: AuthUser; store: StoreProfile | null; stores?: StoreSummary[] }>('/auth/pin-login', {
          ...(byEmail ? { email: userIdOrEmail } : { user_id: Number(userIdOrEmail) }),
          pin,
          device_id: deviceId,
        });
        await prepareStoreTransition(res.store?.id ?? res.user.store_id);
        sessionEpoch.current += 1;
        setToken(res.token);
        persist(res.user, res.store ?? DEFAULT_STORE, { kind: 'account' });
        if (res.stores) persistStores(res.stores);
        setOfflineSession(false);
        await rememberCredential(res.user.email, pin, res.token, res.user, true);
        await db.meta.delete(META.cart);
        await db.meta.delete(META.permissions).catch(() => {});
        return;
      } catch (err) {
        const unreachable = err instanceof ApiError && err.offline;
        if (!unreachable) throw err;

        // Server unreachable — fall back to offline PIN verification
        const offline = await tryOfflinePinLogin(userIdOrEmail, pin);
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
    [persist, persistStores, prepareStoreTransition, store]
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
        await db.meta.delete(META.permissions).catch(() => {});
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
        await db.meta.delete(META.permissions).catch(() => {});
      }
    },
    [persist, store]
  );

  const signInWithGoogle = useCallback(
    async (idToken: string): Promise<GoogleAuthResult> => {
      const deviceId = await getDeviceId();
      const res = await api.post<
        | {
            status: 'signed_in';
            token: string;
            user: AuthUser;
            store: StoreProfile | null;
            stores?: StoreSummary[];
          }
        | {
            status: 'needs_store';
            onboarding_token: string;
            profile: GoogleProfile;
          }
      >('/auth/google', { id_token: idToken, device_id: deviceId }, { timeout: 15000, noRetry: true });

      if (res.status === 'needs_store') {
        return {
          status: 'needs_store',
          onboarding_token: res.onboarding_token,
          profile: res.profile,
        };
      }

      await prepareStoreTransition(res.store?.id ?? res.user.store_id);
      sessionEpoch.current += 1;
      setToken(res.token);
      persist(res.user, res.store ?? DEFAULT_STORE, { kind: 'account', offline: false });
      if (res.stores) persistStores(res.stores);
      setOfflineSession(false);
      await db.meta.bulkDelete([META.cart, META.permissions]).catch(() => {});
      return { status: 'signed_in' };
    },
    [persist, persistStores, prepareStoreTransition]
  );

  const completeGoogleSignup = useCallback(
    async (data: {
      onboarding_token: string;
      store_name: string;
      currency: string;
      phone?: string;
      address?: string;
      pin?: string;
    }) => {
      const pending = await getPendingSyncCount();
      if (pending > 0) {
        throw new ApiError(`PENDING_SYNC:${pending}`, 409, false);
      }
      const res = await api.post<{
        ok: boolean;
        token: string;
        user: AuthUser;
        store: StoreProfile;
        stores: StoreSummary[];
      }>('/auth/google/complete-signup', data, { timeout: 15000, noRetry: true });

      sessionEpoch.current += 1;
      await clearStoreCacheForSwitch();
      setToken(res.token);
      persist(res.user, res.store ?? DEFAULT_STORE, { kind: 'account', offline: false });
      persistStores(res.stores);
      setOfflineSession(false);
      if (data.pin?.trim()) {
        await setAdminPin(data.pin.trim()).catch(() => {});
        await rememberCredential(res.user.email, data.pin.trim(), res.token, res.user, true).catch(() => {});
      }
    },
    [persist, persistStores]
  );

  const linkGoogleAccount = useCallback(
    async (idToken: string) => {
      const res = await api.post<{
        ok: boolean;
        token: string;
        user: AuthUser;
        store: StoreProfile | null;
        stores?: StoreSummary[];
      }>('/auth/google/link', { id_token: idToken }, { timeout: 15000, noRetry: true });
      sessionEpoch.current += 1;
      setToken(res.token);
      persist(res.user, res.store ?? store ?? DEFAULT_STORE, { kind: 'account', offline: false });
      if (res.stores) persistStores(res.stores);
      setOfflineSession(false);
    },
    [persist, persistStores, store]
  );

  const unlinkGoogleAccount = useCallback(async () => {
    const res = await api.del<{ ok: boolean; token: string; user: AuthUser }>('/auth/google/link', {
      timeout: 15000,
      noRetry: true,
    });
    sessionEpoch.current += 1;
    setToken(res.token);
    persist(res.user, store ?? DEFAULT_STORE, { kind: 'account', offline: false });
  }, [persist, store]);

  const switchStore = useCallback(
    async (storeId: number) => {
      const pending = await getPendingSyncCount();
      if (pending > 0) {
        const err = new ApiError(
          `PENDING_SYNC:${pending}`,
          409,
          false
        );
        throw err;
      }
      const res = await api.post<{
        ok: boolean;
        token: string;
        user: AuthUser;
        store: StoreProfile;
        stores: StoreSummary[];
      }>('/auth/stores/switch', { store_id: storeId }, { timeout: 15000, noRetry: true });

      sessionEpoch.current += 1;
      await clearStoreCacheForSwitch();
      setToken(res.token);
      persist(res.user, res.store, { kind: 'account', offline: false });
      persistStores(res.stores);
      setOfflineSession(false);
      // Reload cleanly so every screen fetches fresh records for the new store.
      window.location.assign('/admin');
    },
    [persist, persistStores]
  );

  const createStore = useCallback(
    async (data: { name: string; currency: string; phone?: string; address?: string }) => {
      const pending = await getPendingSyncCount();
      if (pending > 0) {
        throw new ApiError(`PENDING_SYNC:${pending}`, 409, false);
      }
      const res = await api.post<{
        ok: boolean;
        token: string;
        user: AuthUser;
        store: StoreProfile;
        stores: StoreSummary[];
      }>('/auth/stores', data, { timeout: 15000, noRetry: true });

      sessionEpoch.current += 1;
      await clearStoreCacheForSwitch();
      setToken(res.token);
      persist(res.user, res.store, { kind: 'account', offline: false });
      persistStores(res.stores);
      setOfflineSession(false);
      window.location.assign('/admin');
    },
    [persist, persistStores]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      store: store ?? DEFAULT_STORE,
      stores,
      loading,
      offlineSession,
      setupRequired,
      entryScreen,
      checkSetupStatus,
      login,
      loginWithPin,
      signInAsSeller,
      signInWithGoogle,
      completeGoogleSignup,
      linkGoogleAccount,
      unlinkGoogleAccount,
      createStore,
      switchStore,
      refreshStores,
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
      stores,
      loading,
      offlineSession,
      setupRequired,
      entryScreen,
      checkSetupStatus,
      login,
      loginWithPin,
      signInAsSeller,
      signInWithGoogle,
      completeGoogleSignup,
      linkGoogleAccount,
      unlinkGoogleAccount,
      createStore,
      switchStore,
      refreshStores,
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
