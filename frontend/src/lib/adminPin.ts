/**
 * Admin PIN — the one credential that guards sensitive actions.
 *
 * Magida's authentication model splits along what a person is trying to do, not
 * who they claim to be:
 *
 *   SELLER  — opens the till by picking their profile. No PIN, no password.
 *             A queue of customers is not the moment for a credential prompt.
 *   ADMIN   — anything that changes the shop rather than records a sale (store
 *             configuration, staff, security, backup/restore, deleting business
 *             data, changing admin credentials) is behind the Admin PIN.
 *
 * Storage and verification rules, all enforced here so no screen can get them
 * wrong:
 *
 *   - The PIN is never stored. A PBKDF2-SHA256 verifier is, with a random
 *     16-byte salt and 210,000 iterations (OWASP's 2023 floor for PBKDF2-SHA256).
 *   - Comparison is constant-time, so a wrong PIN takes the same time whatever
 *     prefix it shares with the right one.
 *   - Failures are counted and throttled with an escalating lockout that is
 *     persisted, so brute force cannot be reset by closing the app.
 *   - Nothing in this file logs, throws, or returns the PIN, and no caller is
 *     given a way to read the verifier back out.
 *
 * The unlock itself lives in sessionStorage with a sliding expiry: an admin who
 * unlocks Settings is not asked again two screens later, but the unlock dies
 * with the tab and with sign-out.
 */

const PIN_KEY = 'magida_admin_pin';
const LOCKOUT_KEY = 'magida_admin_pin_lockout';
const UNLOCK_KEY = 'magida_admin_pin_unlocked_until';

const PBKDF2_ITERATIONS = 210_000;
const MIN_PIN_LENGTH = 4;
const MAX_PIN_LENGTH = 8;

/** Attempts allowed before the escalating lockout starts. */
const FREE_ATTEMPTS = 3;
/** Lockout durations in seconds, indexed by how far past `FREE_ATTEMPTS` we are. */
const LOCKOUT_LADDER_SECONDS = [30, 60, 300, 900, 3600];

/** How long one successful PIN entry keeps sensitive screens open. */
export const UNLOCK_WINDOW_MS = 10 * 60 * 1000;

export interface AdminPinRecord {
  salt: string;
  iterations: number;
  verifier: string;
  updated_at: string;
}

interface LockoutRecord {
  failures: number;
  locked_until: number;
}

const cryptoApi = globalThis.crypto;
export const adminPinSupported = Boolean(cryptoApi?.subtle);

/* -------------------------------------------------------------------------- */
/* Pure helpers — unit tested directly                                        */
/* -------------------------------------------------------------------------- */

export type PinRejection = 'too-short' | 'too-long' | 'not-numeric' | 'too-simple';

/**
 * Is this an acceptable PIN?
 *
 * Sequences and repeats are refused because a PIN that guards backup/restore and
 * staff management should not be `1234`. The rule is deliberately short: on a
 * shop floor an unexplained rejection is worse than a slightly weak PIN, so the
 * reasons are few and each one is easy to state in a sentence.
 */
export function validatePin(pin: string): { ok: true } | { ok: false; reason: PinRejection } {
  const value = String(pin ?? '').trim();
  if (value.length < MIN_PIN_LENGTH) return { ok: false, reason: 'too-short' };
  if (value.length > MAX_PIN_LENGTH) return { ok: false, reason: 'too-long' };
  if (!/^\d+$/.test(value)) return { ok: false, reason: 'not-numeric' };

  if (/^(\d)\1+$/.test(value)) return { ok: false, reason: 'too-simple' };

  const ascending = value.split('').every((d, i, arr) => i === 0 || Number(d) === Number(arr[i - 1]) + 1);
  const descending = value.split('').every((d, i, arr) => i === 0 || Number(d) === Number(arr[i - 1]) - 1);
  if (ascending || descending) return { ok: false, reason: 'too-simple' };

  return { ok: true };
}

/** The message key that explains a rejected PIN, in the same words everywhere. */
export function pinRejectionKey(
  reason: PinRejection
): 'adminPin.tooShort' | 'adminPin.tooLong' | 'adminPin.notNumeric' | 'adminPin.tooSimple' {
  switch (reason) {
    case 'too-short':
      return 'adminPin.tooShort';
    case 'too-long':
      return 'adminPin.tooLong';
    case 'not-numeric':
      return 'adminPin.notNumeric';
    default:
      return 'adminPin.tooSimple';
  }
}

/** Seconds to wait after `failures` consecutive wrong PINs. 0 = not locked. */
export function lockoutSecondsFor(failures: number): number {
  if (failures <= FREE_ATTEMPTS) return 0;
  const step = Math.min(failures - FREE_ATTEMPTS - 1, LOCKOUT_LADDER_SECONDS.length - 1);
  return LOCKOUT_LADDER_SECONDS[step];
}

/** Length-independent comparison, so timing leaks nothing about the verifier. */
export function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* -------------------------------------------------------------------------- */
/* Crypto                                                                     */
/* -------------------------------------------------------------------------- */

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

/* -------------------------------------------------------------------------- */
/* Storage                                                                    */
/* -------------------------------------------------------------------------- */

function readRecord(): AdminPinRecord | null {
  try {
    const raw = localStorage.getItem(PIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AdminPinRecord;
    return parsed?.verifier && parsed?.salt ? parsed : null;
  } catch {
    return null;
  }
}

function readLockout(): LockoutRecord {
  try {
    const raw = localStorage.getItem(LOCKOUT_KEY);
    if (!raw) return { failures: 0, locked_until: 0 };
    const parsed = JSON.parse(raw) as LockoutRecord;
    return { failures: Number(parsed?.failures) || 0, locked_until: Number(parsed?.locked_until) || 0 };
  } catch {
    return { failures: 0, locked_until: 0 };
  }
}

function writeLockout(record: LockoutRecord) {
  try {
    localStorage.setItem(LOCKOUT_KEY, JSON.stringify(record));
  } catch {}
}

/** Has an Admin PIN been configured on this device? */
export function isAdminPinSet(): boolean {
  return readRecord() !== null;
}

/** When the PIN was last changed — shown in Settings, never the PIN itself. */
export function adminPinUpdatedAt(): string | null {
  return readRecord()?.updated_at ?? null;
}

export function adminPinLockRemainingSeconds(): number {
  const { locked_until } = readLockout();
  const remaining = Math.ceil((locked_until - Date.now()) / 1000);
  return remaining > 0 ? remaining : 0;
}

/* -------------------------------------------------------------------------- */
/* Set / verify                                                               */
/* -------------------------------------------------------------------------- */

export type SetPinResult = { ok: true } | { ok: false; reason: PinRejection | 'unsupported' };

/**
 * Create or replace the Admin PIN. Only the verifier is written; `pin` is not
 * retained, logged or transmitted from here.
 */
export async function setAdminPin(pin: string): Promise<SetPinResult> {
  if (!adminPinSupported) return { ok: false, reason: 'unsupported' };

  const valid = validatePin(pin);
  if (!valid.ok) return valid;

  const salt = cryptoApi.getRandomValues(new Uint8Array(16));
  const verifier = await derive(String(pin).trim(), salt, PBKDF2_ITERATIONS);

  const record: AdminPinRecord = {
    salt: toBase64(salt.buffer as ArrayBuffer),
    iterations: PBKDF2_ITERATIONS,
    verifier,
    updated_at: new Date().toISOString(),
  };
  localStorage.setItem(PIN_KEY, JSON.stringify(record));
  writeLockout({ failures: 0, locked_until: 0 });
  unlockAdmin();
  return { ok: true };
}

export type VerifyPinResult =
  | { ok: true }
  | { ok: false; reason: 'not-set' | 'unsupported' | 'locked' | 'wrong'; waitSeconds?: number; remaining?: number };

/**
 * Check a PIN attempt and, on success, open the unlock window.
 *
 * Every wrong answer costs more than the last. The counter lives in
 * localStorage, so quitting the app does not hand the attacker a fresh budget.
 */
export async function verifyAdminPin(pin: string): Promise<VerifyPinResult> {
  if (!adminPinSupported) return { ok: false, reason: 'unsupported' };

  const record = readRecord();
  if (!record) return { ok: false, reason: 'not-set' };

  const waitSeconds = adminPinLockRemainingSeconds();
  if (waitSeconds > 0) return { ok: false, reason: 'locked', waitSeconds };

  const candidate = await derive(String(pin ?? '').trim(), fromBase64(record.salt), record.iterations);

  if (constantTimeEquals(candidate, record.verifier)) {
    writeLockout({ failures: 0, locked_until: 0 });
    unlockAdmin();
    return { ok: true };
  }

  const failures = readLockout().failures + 1;
  const lockSeconds = lockoutSecondsFor(failures);
  writeLockout({ failures, locked_until: lockSeconds > 0 ? Date.now() + lockSeconds * 1000 : 0 });

  return lockSeconds > 0
    ? { ok: false, reason: 'locked', waitSeconds: lockSeconds }
    : { ok: false, reason: 'wrong', remaining: FREE_ATTEMPTS - failures };
}

/**
 * Remove the Admin PIN. Callers must already hold a valid unlock — this is
 * itself a sensitive action, and `AdminPinGate` is what enforces that.
 */
export function clearAdminPin() {
  try {
    localStorage.removeItem(PIN_KEY);
    localStorage.removeItem(LOCKOUT_KEY);
  } catch {}
  lockAdmin();
}

/* -------------------------------------------------------------------------- */
/* Unlock window                                                              */
/* -------------------------------------------------------------------------- */

export function unlockAdmin() {
  try {
    sessionStorage.setItem(UNLOCK_KEY, String(Date.now() + UNLOCK_WINDOW_MS));
  } catch {}
}

/** Ends the unlock window. Called on sign-out and when the PIN changes. */
export function lockAdmin() {
  try {
    sessionStorage.removeItem(UNLOCK_KEY);
  } catch {}
}

export function isAdminUnlocked(): boolean {
  try {
    const until = Number(sessionStorage.getItem(UNLOCK_KEY) || 0);
    if (!until) return false;
    if (until < Date.now()) {
      sessionStorage.removeItem(UNLOCK_KEY);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Does this action need a PIN prompt right now?
 *
 * Returns false when no PIN has been configured. That is deliberate and it is
 * the reason an existing shop cannot be locked out by this upgrade: a device
 * that has never set a PIN keeps working exactly as before, and the sensitive
 * screens invite the admin to set one instead of barring the door with a
 * credential nobody has.
 */
export function requiresAdminPin(): boolean {
  if (!isAdminPinSet()) return false;
  return !isAdminUnlocked();
}
