/**
 * Session storage and policy — the single source of truth for "who is signed in".
 *
 * Before this module the app had no signed-out state at all: `logout()` wrote a
 * guest *admin* back into localStorage, the boot path re-created one whenever
 * none was stored, and `ProtectedRoute` fell back to the admin role when there
 * was no user. Signing out therefore returned an anonymous device to the admin
 * dashboard, and it survived a refresh because it had been persisted.
 *
 * The model now has exactly three states, and every one of them is explicit:
 *
 *   signed-out  — no session record. The app shows the entry screen.
 *   guest       — an explicit, user-chosen session (`kind: 'guest'`).
 *   account     — a real staff/admin/manager account (`kind: 'account'`).
 *
 * Nothing here touches business data. Sign-out clears the *session* keys only;
 * the catalog, sales queue, customers, store profile, device pairing and the
 * offline credential verifiers all survive, because a cashier signing off a
 * till must never cost the shop its data or its ability to sign back in with no
 * network. See `SESSION_KEYS` / `PRESERVED_KEYS` below — the split is asserted
 * by the regression suite.
 */

import type { OfflineUser } from './offlineAuth';

export type SessionKind = 'guest' | 'account';

export interface StoredSession {
  kind: SessionKind;
  user: OfflineUser;
  /** True when the session was established against the local offline verifier. */
  offline: boolean;
  started_at: string;
}

/* -------------------------------------------------------------------------- */
/* Storage keys                                                               */
/* -------------------------------------------------------------------------- */

export const TOKEN_KEY = 'auth_token';
export const USER_KEY = 'auth_user';
export const SESSION_KEY = 'magida_session';
/** Set once the app has been through first launch, so we never show it twice. */
export const ONBOARDED_KEY = 'magida_onboarded';

/** Cleared on sign-out. Session identity only — never business data. */
export const SESSION_KEYS = [TOKEN_KEY, USER_KEY, SESSION_KEY] as const;

/**
 * Explicitly survives sign-out. Listed here so the intent is reviewable and so
 * the regression suite can assert that a future change does not quietly start
 * wiping a shop's catalog when a cashier signs off.
 */
export const PRESERVED_KEYS = [
  'auth_store', // store profile — branding on the sign-in screen, receipts
  'magida_offline_users', // PBKDF2 verifiers: needed to sign back in offline
  'magida_cached_staff', // staff roster for the profile picker
  'magida_admin_pin', // admin PIN verifier — store security config
  'magida_device_token', // device pairing = store configuration
  'magida_paired_store',
  'magida_device_name',
  'api_base_url', // hub address
  'app_language',
  'dexie_device_id', // receipt numbering continuity
  'magida_install_id',
  'magida_first_installed_at',
  ONBOARDED_KEY,
] as const;

/* -------------------------------------------------------------------------- */
/* Pure policy — no DOM, no storage. Directly unit-tested.                    */
/* -------------------------------------------------------------------------- */

export type EntryScreen = '/welcome' | '/login';

/**
 * Where an unauthenticated device belongs.
 *
 * A brand-new installation gets the welcome screen. Once a store exists — it has
 * been set up, or staff have been cached from a hub — signing out lands on the
 * profile picker instead, because "who are you?" is the right question there,
 * not "would you like to create a store?".
 */
export function entryScreenFor(state: {
  onboarded: boolean;
  hasStaff: boolean;
}): EntryScreen {
  return state.onboarded || state.hasStaff ? '/login' : '/welcome';
}

/** Where a signed-in user belongs. Sellers own the till, everyone else the hub. */
export function homeForRole(role: string | undefined): '/pos' | '/admin' {
  return role === 'seller' ? '/pos' : '/admin';
}

/**
 * Is this session allowed on a route that requires `roles`?
 *
 * The old implementation defaulted a missing user to `'admin'`, which meant a
 * signed-out device rendered the admin dashboard. Absence of a user is now a
 * hard deny — the only safe reading of "no session".
 */
export function canAccess(
  user: { role?: string } | null | undefined,
  roles?: readonly string[]
): boolean {
  if (!user?.role) return false;
  if (!roles || roles.length === 0) return true;
  return roles.includes(user.role);
}

/** A stored session is only usable if it carries a role we recognise. */
export function isValidSession(value: unknown): value is StoredSession {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<StoredSession>;
  if (s.kind !== 'guest' && s.kind !== 'account') return false;
  const role = s.user?.role;
  return role === 'admin' || role === 'manager' || role === 'seller';
}

/* -------------------------------------------------------------------------- */
/* Storage access                                                             */
/* -------------------------------------------------------------------------- */

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

function safeRemove(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {}
}

export function readSession(): StoredSession | null {
  const raw = safeGet(SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return isValidSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeSession(session: StoredSession) {
  safeSet(SESSION_KEY, JSON.stringify(session));
  // `auth_user` is kept in step for the modules that still read it directly.
  safeSet(USER_KEY, JSON.stringify(session.user));
}

/**
 * Erase the session. Business data is untouched by construction: only the three
 * keys in `SESSION_KEYS` are removed.
 */
export function clearSession() {
  for (const key of SESSION_KEYS) safeRemove(key);
}

export function isOnboarded(): boolean {
  return safeGet(ONBOARDED_KEY) === 'true';
}

export function markOnboarded() {
  safeSet(ONBOARDED_KEY, 'true');
}

/* -------------------------------------------------------------------------- */
/* Upgrade path for installs that predate this module                         */
/* -------------------------------------------------------------------------- */

/**
 * Adopt a pre-existing `auth_user` as a real session.
 *
 * Shops upgrading from a build where the guest admin was implicit must not be
 * thrown back to the welcome screen — from their side nothing happened except
 * an app update, and their till is mid-shift. So a legacy `auth_user` is
 * promoted to an explicit session of the matching kind, and the device is
 * marked onboarded. Idempotent, and a no-op once a session already exists.
 */
export function migrateLegacySession(): StoredSession | null {
  if (readSession()) {
    if (!isOnboarded()) markOnboarded();
    return readSession();
  }

  const raw = safeGet(USER_KEY);
  if (!raw) return null;

  let user: OfflineUser;
  try {
    user = JSON.parse(raw);
  } catch {
    safeRemove(USER_KEY);
    return null;
  }

  if (!user?.role) return null;

  const session: StoredSession = {
    kind: user.is_guest ? 'guest' : 'account',
    user,
    offline: false,
    started_at: new Date().toISOString(),
  };
  if (!isValidSession(session)) return null;

  writeSession(session);
  markOnboarded();
  return session;
}
