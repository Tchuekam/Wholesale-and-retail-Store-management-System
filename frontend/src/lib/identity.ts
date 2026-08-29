/**
 * MAGIDA — Global Device & Session Identity
 *
 * This is the single, authoritative source of truth for all identity values
 * used across telemetry, analytics, error tracking, and remote control.
 *
 * Identity model:
 *   install_id  — stable per installation. Survives sessions and updates.
 *                 Stored in localStorage. Never changes once set.
 *   device_id   — stable per physical device. Stored in Dexie meta.
 *                 Same device → same device_id across reinstalls if storage survives.
 *   session_id  — UUID generated on each app open. Cleared when session ends.
 *                 Stored in sessionStorage so it resets on tab close.
 *   user_id     — from auth state, set after login.
 *   store_id    — from store state, set after login.
 *
 * Lifecycle:
 *   PERSON      → user_id (set at login)
 *   DEVICE      → device_id (permanent, hardware-scoped)
 *   INSTALLATION → install_id (permanent per install)
 *   STORE       → store_id (set at login)
 *   SESSION     → session_id (ephemeral, per-open)
 */

const INSTALL_ID_KEY = 'magida_install_id';
const FIRST_SEEN_KEY = 'magida_first_installed_at';
const SESSION_ID_KEY = 'magida_session_id';

// ─── Build-time constants injected by Vite ───────────────────────────────────
declare const __APP_VERSION__: string;
declare const __COMMIT_HASH__: string;
declare const __BUILD_TIME__: string;

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.5.0';
export const COMMIT_HASH: string =
  typeof __COMMIT_HASH__ !== 'undefined' ? __COMMIT_HASH__ : 'unknown';
export const BUILD_TIME: string =
  typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : new Date().toISOString();

// ─── Platform detection ──────────────────────────────────────────────────────

export type Platform = 'android_native' | 'mobile_web' | 'desktop_web';

export function getPlatform(): Platform {
  const isCapacitor = typeof (window as any).Capacitor !== 'undefined' &&
    (window as any).Capacitor?.isNativePlatform?.();
  if (isCapacitor) return 'android_native';
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  return isMobile ? 'mobile_web' : 'desktop_web';
}

export function getEnvironment(): 'production' | 'development' {
  return import.meta.env.PROD ? 'production' : 'development';
}

// ─── Install ID ──────────────────────────────────────────────────────────────

let _cachedInstallId: string | null = null;

function generateId(prefix: string): string {
  const uuid =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
  return `${prefix}_${uuid}`;
}

export function getInstallId(): string {
  if (_cachedInstallId) return _cachedInstallId;
  try {
    let id = localStorage.getItem(INSTALL_ID_KEY);
    if (!id) {
      id = generateId('inst');
      localStorage.setItem(INSTALL_ID_KEY, id);
      localStorage.setItem(FIRST_SEEN_KEY, new Date().toISOString());
    }
    _cachedInstallId = id;
    return id;
  } catch {
    // Private mode or storage unavailable — generate ephemeral ID
    if (!_cachedInstallId) _cachedInstallId = generateId('inst');
    return _cachedInstallId;
  }
}

export function getFirstSeenAt(): string {
  try {
    return localStorage.getItem(FIRST_SEEN_KEY) || new Date().toISOString();
  } catch {
    return new Date().toISOString();
  }
}

// ─── Session ID ──────────────────────────────────────────────────────────────

let _cachedSessionId: string | null = null;

export function getSessionId(): string {
  if (_cachedSessionId) return _cachedSessionId;
  try {
    let id = sessionStorage.getItem(SESSION_ID_KEY);
    if (!id) {
      id = generateId('sess');
      sessionStorage.setItem(SESSION_ID_KEY, id);
    }
    _cachedSessionId = id;
    return id;
  } catch {
    if (!_cachedSessionId) _cachedSessionId = generateId('sess');
    return _cachedSessionId;
  }
}

export function refreshSessionId(): string {
  _cachedSessionId = null;
  try {
    sessionStorage.removeItem(SESSION_ID_KEY);
  } catch {}
  return getSessionId();
}

// ─── Mutable runtime context (set by auth layer after login) ─────────────────

interface RuntimeContext {
  userId: string | null;
  storeId: string | null;
  deviceId: string | null;
}

const _runtimeCtx: RuntimeContext = {
  userId: null,
  storeId: null,
  deviceId: null,
};

export function setIdentityContext(ctx: Partial<RuntimeContext>) {
  if (ctx.userId !== undefined) _runtimeCtx.userId = ctx.userId;
  if (ctx.storeId !== undefined) _runtimeCtx.storeId = ctx.storeId;
  if (ctx.deviceId !== undefined) _runtimeCtx.deviceId = ctx.deviceId;
}

export function clearIdentityContext() {
  _runtimeCtx.userId = null;
  _runtimeCtx.storeId = null;
  // deviceId survives logout — it's hardware-scoped
}

// ─── Full context payload — attached to every telemetry event ─────────────────

export interface IdentityContext {
  install_id: string;
  session_id: string;
  device_id: string | null;
  user_id: string | null;
  store_id: string | null;
  app_version: string;
  commit_hash: string;
  platform: Platform;
  environment: 'production' | 'development';
  language: string;
  screen_width: number;
  screen_height: number;
  online: boolean;
  timestamp: string;
}

export function getIdentityContext(): IdentityContext {
  return {
    install_id: getInstallId(),
    session_id: getSessionId(),
    device_id: _runtimeCtx.deviceId,
    user_id: _runtimeCtx.userId,
    store_id: _runtimeCtx.storeId,
    app_version: APP_VERSION,
    commit_hash: COMMIT_HASH,
    platform: getPlatform(),
    environment: getEnvironment(),
    language: navigator.language || 'fr',
    screen_width: window.screen?.width ?? 0,
    screen_height: window.screen?.height ?? 0,
    online: navigator.onLine,
    timestamp: new Date().toISOString(),
  };
}

// ─── Device metadata (richer than identity — used for heartbeat) ──────────────

export function getDeviceMetadata() {
  return {
    ...getIdentityContext(),
    user_agent: navigator.userAgent,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    first_installed_at: getFirstSeenAt(),
  };
}
