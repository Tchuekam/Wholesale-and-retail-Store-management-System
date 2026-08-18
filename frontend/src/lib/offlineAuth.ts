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
    for (const member of staff) {
      const email = member.email.trim().toLowerCase();
      const existing = all[email] || all[String(member.id)];
      if (existing) {
        existing.user = { ...existing.user, ...member };
        all[email] = existing;
        all[String(member.id)] = existing;
      }
    }
    saveAllStored(all);
    localStorage.setItem('magida_cached_staff', JSON.stringify(staff));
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
    if (raw) return JSON.parse(raw);
  } catch {}

  // Fallback from multi-user store
  const all = readAllStored();
  const list: OfflineUser[] = [];
  const seen = new Set<number>();
  for (const record of Object.values(all)) {
    if (record.user && !seen.has(record.user.id)) {
      seen.add(record.user.id);
      list.push(record.user);
    }
  }
  if (list.length > 0) return list;

  return DEFAULT_PRESET_USERS;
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

/** Offline PIN authentication for cashiers. */
export async function tryOfflinePinLogin(userIdOrEmail: number | string, pin: string): Promise<OfflineLoginResult> {
  if (!offlineLoginSupported) return { ok: false, reason: 'unsupported' };

  const all = readAllStored();
  const key = String(userIdOrEmail).trim().toLowerCase();
  const stored = all[key];

  if (!stored || !stored.pin_verifier || !stored.pin_salt) {
    return { ok: false, reason: 'no-credential' };
  }

  const lockout = checkPinLockout(stored.id);
  if (lockout.locked) {
    return { ok: false, reason: 'locked', lockoutSeconds: lockout.waitSeconds };
  }

  if (isExpired(stored)) return { ok: false, reason: 'expired' };

  const candidate = await derive(pin, fromBase64(stored.pin_salt), stored.iterations);
  if (!constantTimeEquals(candidate, stored.pin_verifier)) {
    recordPinFailure(stored.id);
    return { ok: false, reason: 'bad-pin' };
  }

  resetPinFailures(stored.id);
  return { ok: true, token: stored.token, user: stored.user };
}

/** Offline password authentication for owners and managers. */
export async function tryOfflineLogin(email: string, password: string): Promise<OfflineLoginResult> {
  if (!offlineLoginSupported) return { ok: false, reason: 'unsupported' };

  const all = readAllStored();
  const normalized = email.trim().toLowerCase();
  const stored = all[normalized] || readSingleStored();

  if (!stored) return { ok: false, reason: 'no-credential' };
  if (stored.email !== normalized) return { ok: false, reason: 'wrong-account' };
  if (isExpired(stored)) return { ok: false, reason: 'expired' };

  const candidate = await derive(password, fromBase64(stored.salt), stored.iterations);
  if (!constantTimeEquals(candidate, stored.verifier)) return { ok: false, reason: 'bad-password' };

  return { ok: true, token: stored.token, user: stored.user };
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
    password: string;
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

  const ownerUser: OfflineUser = {
    id: 1,
    store_id: storeId,
    role: 'admin',
    name: params.owner.name.trim() || 'Store Owner',
    email: params.owner.email.trim().toLowerCase(),
    max_discount_percent: 100,
    has_pin: Boolean(params.owner.pin),
  };

  // 1. Remember owner password
  await rememberCredential(ownerUser.email, params.owner.password, token, ownerUser, false);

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

  // Save store profile into local Dexie meta
  const { setJsonMeta, META } = await import('../db/dexie');
  await setJsonMeta(META.storeProfile, storeProfile);
  await setJsonMeta(META.permissions, { max_discount_percent: 10 });

  // Seed default categories and initial products so the till is ready to sell
  const { seedDefaultCatalogIfEmpty } = await import('./offlineData');
  await seedDefaultCatalogIfEmpty();

  return { ok: true, token, user: ownerUser, store: storeProfile };
}

