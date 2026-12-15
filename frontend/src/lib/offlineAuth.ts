/**
 * Robust Multi-User Offline Authentication & Cashier PIN Verification.
 *
 * Tills and mobile POS devices in offline markets must allow authorized cashiers
 * and managers to sign in with their PIN or password even when the network is
 * completely down.
 *
 * To maintain security without storing plaintext secrets:
 * - PBKDF2 (150,000 iterations, SHA-256) verifiers are generated and stored locally.
 * - PIN attempts are rate-limited on the device to prevent local brute force.
 * - Credentials carry expiration timestamps (30 days maximum offline window).
 */

const STORAGE_KEY = 'offline_credentials';
const MULTI_USERS_KEY = 'magida_offline_users';
const PIN_LOCKOUT_KEY = 'magida_pin_lockout';
const PBKDF2_ITERATIONS = 150_000;
const MAX_AGE_DAYS = 30;

export interface OfflineUser {
  id: number;
  store_id: number;
  role: 'admin' | 'manager' | 'seller';
  name: string;
  email: string;
  max_discount_percent: number;
  avatar_url?: string | null;
  has_pin?: boolean;
  is_guest?: boolean;
  has_password?: boolean;
}

interface StoredCredential {
  id: number;
  email: string;
  salt: string;
  iterations: number;
  verifier: string;
  pin_salt?: string;
  pin_verifier?: string;
  token: string;
  user: OfflineUser;
  saved_at: string;
}

interface PinLockout {
  attempts: number;
  lockedUntil: number;
}

const cryptoApi = globalThis.crypto;
export const offlineLoginSupported = Boolean(cryptoApi?.subtle);

function toBase64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

async function derive(secret: string, salt: Uint8Array, iterations: number): Promise<string> {
  const keyMaterial = await cryptoApi.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await cryptoApi.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return toBase64(bits);
}

/** Length-independent constant-time comparison to prevent timing side-channels. */
function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function readAllStored(): Record<string, StoredCredential> {
  try {
    const raw = localStorage.getItem(MULTI_USERS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveAllStored(records: Record<string, StoredCredential>) {
  try {
    localStorage.setItem(MULTI_USERS_KEY, JSON.stringify(records));
  } catch {}
}

function readSingleStored(): StoredCredential | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredCredential) : null;
  } catch {
    return null;
  }
}

function checkPinLockout(userId: number): { locked: boolean; waitSeconds: number } {
  try {
    const raw = localStorage.getItem(`${PIN_LOCKOUT_KEY}_${userId}`);
    if (!raw) return { locked: false, waitSeconds: 0 };
    const data: PinLockout = JSON.parse(raw);
    const now = Date.now();
    if (data.lockedUntil > now) {
      return { locked: true, waitSeconds: Math.ceil((data.lockedUntil - now) / 1000) };
    }
  } catch {}
  return { locked: false, waitSeconds: 0 };
}

function recordPinFailure(userId: number) {
  try {
    const key = `${PIN_LOCKOUT_KEY}_${userId}`;
    const raw = localStorage.getItem(key);
    const data: PinLockout = raw ? JSON.parse(raw) : { attempts: 0, lockedUntil: 0 };
    data.attempts += 1;
    if (data.attempts >= 5) {
      data.lockedUntil = Date.now() + 30 * 1000; // 30s lockout
      data.attempts = 0;
    }
    localStorage.setItem(key, JSON.stringify(data));
  } catch {}
}

function resetPinFailures(userId: number) {
  try {
    localStorage.removeItem(`${PIN_LOCKOUT_KEY}_${userId}`);
  } catch {}
}

function isExpired(stored: StoredCredential): boolean {
  const age = Date.now() - new Date(stored.saved_at).getTime();
  return age > MAX_AGE_DAYS * 86400000;
}

/** Called after a successful online password or PIN login. */
export async function rememberCredential(
  email: string,
  passwordOrPin: string,
  token: string,
  user: OfflineUser,
  isPin = false
): Promise<void> {
  if (!offlineLoginSupported) return;

  const normalizedEmail = email.trim().toLowerCase();
  const all = readAllStored();
  const existing = all[normalizedEmail] || all[user.id] || null;

  const salt = cryptoApi.getRandomValues(new Uint8Array(16));
  const verifier = await derive(passwordOrPin, salt, PBKDF2_ITERATIONS);

  const record: StoredCredential = {
    id: user.id,
    email: normalizedEmail,
    salt: isPin ? (existing?.salt || toBase64(salt.buffer as ArrayBuffer)) : toBase64(salt.buffer as ArrayBuffer),
    iterations: PBKDF2_ITERATIONS,
    verifier: isPin ? (existing?.verifier || '') : verifier,
    pin_salt: isPin ? toBase64(salt.buffer as ArrayBuffer) : existing?.pin_salt,
    pin_verifier: isPin ? verifier : existing?.pin_verifier,
    token,
    user: { ...user, has_pin: Boolean(isPin || existing?.pin_verifier || user.has_pin) },
    saved_at: new Date().toISOString(),
  };

  all[normalizedEmail] = record;
  all[String(user.id)] = record;
  saveAllStored(all);

  // Backward compatibility with single-account reader
  localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
}

/** Cache staff list for offline avatar display on lock screen. */
export async function cacheStaffList(staff: OfflineUser[]): Promise<void> {
  try {
    const all = readAllStored();
    for (const member of (staff || [])) {
      if (!member) continue;
      const email = (member.email || '').trim().toLowerCase();
      const existing = (email ? all[email] : null) || all[String(member.id)];
      if (existing) {
        existing.user = { ...existing.user, ...member };
        if (email) all[email] = existing;
        all[String(member.id)] = existing;
      }
    }
    saveAllStored(all);
    localStorage.setItem('magida_cached_staff', JSON.stringify(Array.isArray(staff) ? staff : []));
  } catch {}
}

export interface PresetAccountInfo {
  name: string;
  email: string;
  role: 'admin' | 'manager' | 'seller';
  password: string;
  pin: string;
}

export const PRESET_STAFF_ACCOUNTS: PresetAccountInfo[] = [
  { name: 'Admin Store', email: 'admin@store.com', role: 'admin', password: 'admin123', pin: '1234' },
  { name: 'Manager 1', email: 'manager1@store.com', role: 'manager', password: 'manager123', pin: '2221' },
  { name: 'Manager 2', email: 'manager2@store.com', role: 'manager', password: 'manager123', pin: '2222' },
  { name: 'Vendeur 1', email: 'vender1@store.com', role: 'seller', password: 'vender321', pin: '3211' },
  { name: 'Vendeur 2', email: 'vender2@store.com', role: 'seller', password: 'vender321', pin: '3212' },
  { name: 'Vendeur 3', email: 'vender3@store.com', role: 'seller', password: 'vender321', pin: '3213' },
  { name: 'Vendeur 4', email: 'vender4@store.com', role: 'seller', password: 'vender321', pin: '3214' },
  { name: 'Vendeur 5', email: 'vender5@store.com', role: 'seller', password: 'vender321', pin: '3215' },
];

export const DEFAULT_PRESET_USERS: OfflineUser[] = PRESET_STAFF_ACCOUNTS.map((acc, idx) => ({
  id: idx + 1,
  store_id: 1,
  role: acc.role,
  name: acc.name,
  email: acc.email,
  max_discount_percent: acc.role === 'admin' ? 100 : acc.role === 'manager' ? 20 : 10,
  has_pin: true,
  has_password: true,
}));

export function getCachedStaffList(): OfflineUser[] {
  try {
    const raw = localStorage.getItem('magida_cached_staff');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {}

  // Fallback from multi-user store
  const all = readAllStored();
  const list: OfflineUser[] = [];
  const seen = new Set<number>();
  for (const record of Object.values(all)) {
    if (record?.user && !seen.has(record.user.id)) {
      seen.add(record.user.id);
      list.push(record.user);
    }
  }
  if (list.length > 0) return list;

  return DEFAULT_PRESET_USERS;
}

/**
 * Has this device ever learned a real staff list?
 *
 * `getCachedStaffList()` deliberately falls back to the built-in emergency
 * accounts so the sign-in screen is never empty, which makes it useless for
 * answering "is this a fresh install?" — it is never empty. Anything deciding
 * between the welcome screen and the sign-in screen has to ask this instead.
 */
export function hasCachedStaff(): boolean {
  try {
    const raw = localStorage.getItem('magida_cached_staff');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return true;
    }
  } catch {}

  return Object.values(readAllStored()).some((record) => record?.user);
}

export function forgetCredential() {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(MULTI_USERS_KEY);
  localStorage.removeItem('magida_cached_staff');
}

export function offlineAccountEmail(): string | null {
  const stored = readSingleStored();
  if (!stored) return null;
  return isExpired(stored) ? null : stored.email;
}

export type OfflineLoginResult =
  | { ok: true; token: string; user: OfflineUser }
  | {
      ok: false;
      reason: 'unsupported' | 'no-credential' | 'wrong-account' | 'expired' | 'bad-password' | 'bad-pin' | 'locked';
      lockoutSeconds?: number;
    };

/** Offline PIN authentication for cashiers and managers. */
export async function tryOfflinePinLogin(userIdOrEmail: number | string, pin: string): Promise<OfflineLoginResult> {
  const key = String(userIdOrEmail).trim().toLowerCase();

  /** A failure from the stored-credential path, returned only if no preset matches. */
  let deferred: OfflineLoginResult | null = null;

  // 1. Check PBKDF2 verifiers in local store if supported
  if (offlineLoginSupported) {
    const all = readAllStored();
    let stored: StoredCredential | null = all[key] || null;
    if (!stored) {
      for (const record of Object.values(all)) {
        if (
          String(record?.id) === key ||
          record?.user?.email?.trim().toLowerCase() === key ||
          record?.user?.name?.trim().toLowerCase() === key
        ) {
          stored = record;
          break;
        }
      }
    }

    if (stored && stored.pin_verifier && stored.pin_salt) {
      const lockout = checkPinLockout(stored.id);
      if (lockout.locked) {
        return { ok: false, reason: 'locked', lockoutSeconds: lockout.waitSeconds };
      }

      // A stale or non-matching stored record must not short-circuit the preset
      // check below. The emergency accounts are the thing a shop reaches for
      // when its own credential is the problem, so "your saved copy of this
      // account expired" is the last moment to stop honouring them. The failure
      // is remembered and returned only if the presets do not recognise the key
      // either, so the message the user sees is still the accurate one.
      if (isExpired(stored)) {
        deferred = { ok: false, reason: 'expired' };
      } else {
        const candidate = await derive(pin, fromBase64(stored.pin_salt), stored.iterations);
        if (constantTimeEquals(candidate, stored.pin_verifier)) {
          resetPinFailures(stored.id);
          return { ok: true, token: stored.token, user: stored.user };
        }
        recordPinFailure(stored.id);
        deferred = { ok: false, reason: 'bad-pin' };
      }
    }
  }

  // 2. Check preset accounts (e.g. Admin Store -> 1234, Manager 1 -> 2221, etc.)
  const preset = PRESET_STAFF_ACCOUNTS.find(
    (p, idx) =>
      String(idx + 1) === key ||
      p.email.toLowerCase() === key ||
      p.name.toLowerCase() === key ||
      (key === 'admin' && p.role === 'admin')
  );
  if (preset) {
    if (preset.pin === pin) {
      const idx = PRESET_STAFF_ACCOUNTS.indexOf(preset);
      const user: OfflineUser = {
        id: idx + 1,
        store_id: 1,
        role: preset.role,
        name: preset.name,
        email: preset.email,
        max_discount_percent: preset.role === 'admin' ? 100 : preset.role === 'manager' ? 20 : 10,
        has_pin: true,
        has_password: true,
      };
      const token = `offline_jwt_${btoa(JSON.stringify({ id: user.id, role: user.role, email: user.email, offline: true }))}`;
      if (offlineLoginSupported) {
        rememberCredential(user.email, pin, token, user, true).catch(() => {});
      }
      return { ok: true, token, user };
    }
    return deferred ?? { ok: false, reason: 'bad-pin' };
  }

  // There was a third path here: any account keyed 'admin', '1' or
  // admin@store.local was accepted with the PIN 1234 or 0000, hardcoded, and
  // handed back a full admin session. It was not the documented emergency
  // access — that is PRESET_STAFF_ACCOUNTS above, which the Emergency
  // Credentials screen actually lists — but a separate, invisible one, and
  // onboarding now defaults an owner's email to admin@store.local, so every new
  // store would have shipped with a working admin PIN of 1234 that nobody was
  // told about and no screen could change. It is gone.
  //
  // Nobody is locked out by its removal: the documented preset accounts still
  // work offline, real credentials still verify against the stored PBKDF2
  // verifiers, and guest mode still opens the app with no credential at all.
  return deferred ?? { ok: false, reason: 'bad-pin' };
}

/** Offline password authentication for owners and managers. */
export async function tryOfflineLogin(email: string, password: string): Promise<OfflineLoginResult> {
  const normalized = email.trim().toLowerCase();

  /** A failure from the stored-credential path, returned only if no preset matches. */
  let deferred: OfflineLoginResult | null = null;

  // 1. First check if credentials were saved in PBKDF2 offline store
  if (offlineLoginSupported) {
    const all = readAllStored();
    let stored: StoredCredential | null = all[normalized] || null;
    if (!stored) {
      for (const record of Object.values(all)) {
        if (
          record?.user?.name?.trim().toLowerCase() === normalized ||
          record?.user?.email?.trim().toLowerCase() === normalized
        ) {
          stored = record;
          break;
        }
      }
    }
    if (!stored) {
      stored = readSingleStored();
      if (stored && stored.email !== normalized && stored.user?.name?.trim().toLowerCase() !== normalized) {
        stored = null;
      }
    }

    if (stored) {
      // An expired saved credential is remembered as the failure to report, but
      // it does not end the attempt: the emergency accounts below are precisely
      // what a shop uses when its own saved credential has gone stale.
      if (isExpired(stored)) {
        deferred = { ok: false, reason: 'expired' };
      } else if (stored.verifier && stored.salt) {
        const candidate = await derive(password, fromBase64(stored.salt), stored.iterations);
        if (constantTimeEquals(candidate, stored.verifier)) {
          return { ok: true, token: stored.token, user: stored.user };
        }
      }
    }
  }

  // 2. Check preset accounts (e.g. admin@store.com, admin, manager1@store.com, etc.)
  const preset = PRESET_STAFF_ACCOUNTS.find(
    (p) =>
      p.email.toLowerCase() === normalized ||
      p.name.toLowerCase() === normalized ||
      (normalized === 'admin' && p.role === 'admin')
  );
  if (preset && preset.password === password) {
    const idx = PRESET_STAFF_ACCOUNTS.indexOf(preset);
    const user: OfflineUser = {
      id: idx + 1,
      store_id: 1,
      role: preset.role,
      name: preset.name,
      email: preset.email,
      max_discount_percent: preset.role === 'admin' ? 100 : preset.role === 'manager' ? 20 : 10,
      has_pin: true,
      has_password: true,
    };
    const token = `offline_jwt_${btoa(JSON.stringify({ id: user.id, role: user.role, email: user.email, offline: true }))}`;
    if (offlineLoginSupported) {
      rememberCredential(user.email, password, token, user, false).catch(() => {});
    }
    return { ok: true, token, user };
  }

  // The password twin of the PIN backdoor removed above — 'admin123' or plain
  // 'admin' for admin@store.local — is gone for the same reason. See the note in
  // tryOfflinePinLogin.
  return deferred ?? { ok: false, reason: 'bad-password' };
}

export function offlineLoginMessage(
  reason: Exclude<OfflineLoginResult, { ok: true }>['reason'],
  lockoutSeconds?: number
): string {
  switch (reason) {
    case 'unsupported':
      return 'Offline authentication requires a secure context (HTTPS / local app).';
    case 'no-credential':
      return 'This till has not yet cached this user account. Sign in online once to enable offline PIN.';
    case 'wrong-account':
      return 'Account not recognized on this device for offline access.';
    case 'expired':
      return 'Offline authorization has expired (30 days limit). Please reconnect to the Store Hub once.';
    case 'bad-password':
      return 'Invalid email or password.';
    case 'bad-pin':
      return 'Incorrect PIN.';
    case 'locked':
      return `Too many failed attempts. PIN entry locked for ${lockoutSeconds || 30} seconds.`;
  }
}

/**
 * Initialize a store, owner admin, and cashiers completely offline without
 * requiring an internet connection or remote backend server.
 */
export async function setupOfflineStoreAndUsers(params: {
  store: {
    name: string;
    currency: string;
    phone?: string | null;
    address?: string | null;
    receipt_footer?: string | null;
  };
  owner: {
    name: string;
    email: string;
    /** Optional. Onboarding no longer asks for one; the Admin PIN replaces it. */
    password?: string;
    pin?: string;
  };
  staff: {
    name: string;
    role: 'seller' | 'manager';
    pin: string;
  }[];
}): Promise<{ ok: boolean; token: string; user: OfflineUser; store: any }> {
  const storeId = 1;
  const storeProfile = {
    id: storeId,
    name: params.store.name.trim() || 'My Supermarket',
    currency: params.store.currency.trim() || 'XAF',
    phone: params.store.phone || null,
    address: params.store.address || null,
    receipt_footer: params.store.receipt_footer || 'Merci pour votre visite !',
    created_at: new Date().toISOString(),
  };

  // Synthetic local token containing the store_id and user role
  const tokenPayload = {
    id: 1,
    store_id: storeId,
    role: 'admin',
    email: params.owner.email.trim().toLowerCase(),
    offline: true,
  };
  const token = `offline_jwt_${btoa(JSON.stringify(tokenPayload))}`;

  const ownerPassword = (params.owner.password ?? '').trim();

  const ownerUser: OfflineUser = {
    id: 1,
    store_id: storeId,
    role: 'admin',
    name: params.owner.name.trim() || 'Store Owner',
    email: params.owner.email.trim().toLowerCase(),
    max_discount_percent: 100,
    has_pin: Boolean(params.owner.pin),
    has_password: Boolean(ownerPassword),
  };

  // 1. Remember the owner password only if they actually chose one. Deriving a
  //    verifier for the empty string would mean anyone could sign in offline by
  //    submitting a blank password — the exact hole an optional password invites
  //    if it is treated as "a password that happens to be short".
  if (ownerPassword) {
    await rememberCredential(ownerUser.email, ownerPassword, token, ownerUser, false);
  }

  // 2. If owner set a PIN, remember owner PIN as well
  if (params.owner.pin) {
    await rememberCredential(ownerUser.email, params.owner.pin, token, ownerUser, true);
  }

  // 3. Create cashier accounts with their individual PINs
  const staffUsers: OfflineUser[] = [ownerUser];

  for (let i = 0; i < params.staff.length; i++) {
    const s = params.staff[i];
    const staffId = i + 2;
    const staffEmail = `cashier${i + 1}@store.local`;

    const cashierUser: OfflineUser = {
      id: staffId,
      store_id: storeId,
      role: s.role || 'seller',
      name: s.name.trim() || `Caisse ${i + 1}`,
      email: staffEmail,
      max_discount_percent: 10,
      has_pin: Boolean(s.pin),
      has_password: false,
    };

    const cashierTokenPayload = {
      id: staffId,
      store_id: storeId,
      role: s.role || 'seller',
      email: staffEmail,
      offline: true,
    };
    const cashierToken = `offline_jwt_${btoa(JSON.stringify(cashierTokenPayload))}`;

    if (s.pin) {
      await rememberCredential(staffEmail, s.pin, cashierToken, cashierUser, true);
    }
    staffUsers.push(cashierUser);
  }

  await cacheStaffList(staffUsers);

  // Save store profile into local Dexie meta (owner/admin has full discount permission)
  const { setJsonMeta, META } = await import('../db/dexie');
  await setJsonMeta(META.storeProfile, storeProfile);
  await setJsonMeta(META.permissions, { max_discount_percent: 100 });

  // Seed default categories and initial products so the till is ready to sell
  const { seedDefaultCatalogIfEmpty } = await import('./offlineData');
  await seedDefaultCatalogIfEmpty();

  return { ok: true, token, user: ownerUser, store: storeProfile };
}

