/**
 * Offline sign-in.
 *
 * A till that has been power-cycled overnight must still open in the morning
 * when the internet is down. To allow that without ever storing a password, the
 * first successful online login saves a PBKDF2 verifier: enough to check a
 * password typed later, not enough to recover it.
 *
 * The saved credential expires so a device cannot stay signed in indefinitely
 * after an account has been disabled — a disabled account is also rejected on
 * the very next sync.
 */

const STORAGE_KEY = 'offline_credentials';
const PBKDF2_ITERATIONS = 150_000;
/** How long a device may keep signing in offline before it must reach the server. */
const MAX_AGE_DAYS = 30;

export interface OfflineUser {
  id: number;
  store_id: number;
  role: 'admin' | 'manager' | 'seller';
  name: string;
  email: string;
  max_discount_percent: number;
  avatar_url?: string | null;
}

interface StoredCredential {
  email: string;
  salt: string;
  iterations: number;
  verifier: string;
  token: string;
  user: OfflineUser;
  saved_at: string;
}

const cryptoApi = globalThis.crypto;
export const offlineLoginSupported = Boolean(cryptoApi?.subtle);

function toBase64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const keyMaterial = await cryptoApi.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await cryptoApi.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return toBase64(bits);
}

/** Length-independent comparison so a wrong password leaks no timing signal. */
function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function readStored(): StoredCredential | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredCredential) : null;
  } catch {
    return null;
  }
}

/** Called after a successful online login. */
export async function rememberCredential(
  email: string,
  password: string,
  token: string,
  user: OfflineUser
): Promise<void> {
  if (!offlineLoginSupported) return;
  const salt = cryptoApi.getRandomValues(new Uint8Array(16));
  const verifier = await derive(password, salt, PBKDF2_ITERATIONS);
  const record: StoredCredential = {
    email: email.trim().toLowerCase(),
    salt: toBase64(salt.buffer as ArrayBuffer),
    iterations: PBKDF2_ITERATIONS,
    verifier,
    token,
    user,
    saved_at: new Date().toISOString(),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
}

export function forgetCredential() {
  localStorage.removeItem(STORAGE_KEY);
}

/** Which account, if any, this device can sign in offline. */
export function offlineAccountEmail(): string | null {
  const stored = readStored();
  if (!stored) return null;
  return isExpired(stored) ? null : stored.email;
}

function isExpired(stored: StoredCredential): boolean {
  const age = Date.now() - new Date(stored.saved_at).getTime();
  return age > MAX_AGE_DAYS * 86400000;
}

export type OfflineLoginResult =
  | { ok: true; token: string; user: OfflineUser }
  | { ok: false; reason: 'unsupported' | 'no-credential' | 'wrong-account' | 'expired' | 'bad-password' };

export async function tryOfflineLogin(email: string, password: string): Promise<OfflineLoginResult> {
  if (!offlineLoginSupported) return { ok: false, reason: 'unsupported' };

  const stored = readStored();
  if (!stored) return { ok: false, reason: 'no-credential' };
  if (stored.email !== email.trim().toLowerCase()) return { ok: false, reason: 'wrong-account' };
  if (isExpired(stored)) return { ok: false, reason: 'expired' };

  const candidate = await derive(password, fromBase64(stored.salt), stored.iterations);
  if (!constantTimeEquals(candidate, stored.verifier)) return { ok: false, reason: 'bad-password' };

  return { ok: true, token: stored.token, user: stored.user };
}

/**
 * Explain the failure in terms of what the person can actually do about it.
 *
 * `deviceOffline` distinguishes the two very different situations that both
 * surface as a failed fetch: the device genuinely has no network, versus the
 * device is online but the store's server did not answer. Telling someone with
 * four bars of signal that they "need an internet connection" is both wrong and
 * infuriating, and sends them chasing the wrong problem.
 */
export function offlineLoginMessage(
  reason: Exclude<OfflineLoginResult, { ok: true }>['reason'],
  deviceOffline = !navigator.onLine
): string {
  switch (reason) {
    case 'unsupported':
      return 'Offline sign-in needs a secure (https) connection. Ask your administrator to enable HTTPS.';
    case 'no-credential':
      return deviceOffline
        ? 'You need an internet connection the first time you sign in on this device.'
        : 'Cannot reach the store server. Your device is online, so the server may be down — ask your administrator to check it.';
    case 'wrong-account':
      return deviceOffline
        ? 'Only the last account used on this device can sign in offline.'
        : 'Cannot reach the store server, and this account has not signed in on this device before.';
    case 'expired':
      return 'This device has been offline too long. Connect to the store server once to sign in again.';
    case 'bad-password':
      return 'Invalid email or password.';
  }
}
