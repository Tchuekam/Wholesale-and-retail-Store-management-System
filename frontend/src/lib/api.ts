// Base URL: in production nginx proxies /api on the same domain to the Node
// backend, so no build-time config is needed. For local dev against a backend on
// another port, set VITE_API_URL in a .env file, e.g.
//   VITE_API_URL=http://localhost:4000/api
// In the Android app there is no same domain to proxy from, so the base URL is
// resolved per request from the address saved on the device. See lib/serverUrl.ts.
import { getApiBase } from './serverUrl';
import { getDeviceToken } from './devicePairing';
import { getInstallId } from './identity';
import { translateOutsideProvider } from './i18n';

/** Requests must fail fast — a till waiting on a hung socket looks broken. */
const DEFAULT_TIMEOUT = 15_000;
const HEALTH_TIMEOUT = 4_000;

export function isOfflineToken(token: string | null | undefined): boolean {
  return Boolean(token && token.startsWith('offline_jwt_'));
}

export function hasRealAuthToken(): boolean {
  const token = localStorage.getItem('auth_token');
  return Boolean(token && !isOfflineToken(token));
}

export function isOfflineSession(): boolean {
  try {
    const token = localStorage.getItem('auth_token');
    return isOfflineToken(token) && !getDeviceToken();
  } catch {
    return false;
  }
}

function getToken(): string | null {
  const userToken = localStorage.getItem('auth_token');
  if (userToken && !isOfflineToken(userToken)) return userToken;
  return getDeviceToken();
}

let cachedDeviceId: string | null = null;
function getHeaderDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    cachedDeviceId = localStorage.getItem('dexie_device_id') || '';
  } catch {}
  return cachedDeviceId || '';
}

export function setCachedDeviceId(id: string) {
  cachedDeviceId = id;
}

export function setToken(token: string | null) {
  if (token) localStorage.setItem('auth_token', token);
  else localStorage.removeItem('auth_token');
}

export class ApiError extends Error {
  status: number;
  /** True when the request never reached the server (offline, DNS, timeout). */
  offline: boolean;

  constructor(message: string, status: number, offline = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.offline = offline;
  }
}

/**
 * Called whenever the server rejects our token. The app subscribes to this so an
 * expired or revoked session signs the user out instead of silently failing to
 * sync forever.
 */
let authErrorHandler: (() => void) | null = null;
export function onAuthError(handler: (() => void) | null) {
  authErrorHandler = handler;
}

/**
 * Asked to produce a token when a request comes back unauthorized. Resolves true
 * if a usable one is now stored, so the caller can retry.
 *
 * This exists because a session and its token have separate lifetimes. Without
 * it, a screen that happens to fetch before the token lands — or after it
 * expires — fails permanently and every screen has to grow its own recovery.
 * One retry here fixes all of them, including the `401 No token provided` that
 * left the hub screens dead on a restored guest session.
 */
let tokenRefresher: (() => Promise<boolean>) | null = null;
export function onTokenRefresh(handler: (() => Promise<boolean>) | null) {
  tokenRefresher = handler;
}

/** Shared so twelve concurrent 401s cause one refresh, not twelve. */
let inFlightRefresh: Promise<boolean> | null = null;
function refreshToken(): Promise<boolean> {
  if (!tokenRefresher) return Promise.resolve(false);
  if (!inFlightRefresh) {
    inFlightRefresh = tokenRefresher()
      .catch(() => false)
      .finally(() => {
        inFlightRefresh = null;
      });
  }
  return inFlightRefresh;
}

/**
 * For the few requests made with fetch directly (the AI agent's answer
 * stream), which skip request() and so its session handling. Call it after a
 * 401 with the Authorization header that was sent. Resolves true when a usable
 * token is now stored and the request can be sent once more; otherwise ends
 * the session the way every other screen does, and resolves false.
 */
export async function recoverFromUnauthorized(sentAuthorization?: string | null): Promise<boolean> {
  const sent = String(sentAuthorization || '').replace(/^Bearer\s+/i, '') || null;
  const current = getToken();
  if (current && current !== sent) return true;
  if (await refreshToken()) return true;
  authErrorHandler?.();
  return false;
}

interface RequestOptions extends RequestInit {
  timeout?: number;
  /** Set on the retry, and on the token endpoints themselves, to stop recursion. */
  noRetry?: boolean;
}

/**
 * Credential-verification endpoints legitimately return HTTP 401 when the user
 * enters a wrong password or PIN. Those 401s must surface as an ApiError to the
 * form rather than triggering token refresh or signing out an active session.
 */
function isCredentialCheckFailure(path: string, errorMessage?: string): boolean {
  const clean = path.split('?')[0].replace(/\/+$/, '');
  if (clean === '/auth/login' || clean === '/auth/pin-login') return true;
  if (clean === '/auth/password' || clean === '/auth/pin' || clean === '/auth/google/link') {
    const msg = String(errorMessage || '').toLowerCase();
    const isSessionRejection =
      msg.includes('token') ||
      msg.includes('session') ||
      msg.includes('account is no longer active') ||
      msg.includes('account disabled') ||
      msg.includes('device has been revoked') ||
      msg.includes('device revoked');
    return !isSessionRejection;
  }
  return false;
}

/**
 * The identity headers every request carries. Exported for the live change
 * feed (lib/liveSync.ts), which streams with fetch and so builds its own.
 */
export function buildIdentityHeaders(): Record<string, string> {
  const token = getToken();
  const deviceId = getHeaderDeviceId();
  const installId = getInstallId();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(deviceId ? { 'x-device-id': deviceId } : {}),
    ...(installId ? { 'x-install-id': installId } : {}),
  };
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { timeout = DEFAULT_TIMEOUT, noRetry, ...init } = options;
  const token = getToken();
  const deviceId = getHeaderDeviceId();
  const installId = getInstallId();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const _startMs = Date.now();

  let res: Response;
  try {
    res = await fetch(`${getApiBase()}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(deviceId ? { 'x-device-id': deviceId } : {}),
        ...(installId ? { 'x-install-id': installId } : {}),
        ...(init.headers || {}),
      },
    });
  } catch (err: any) {
    const durationMs = Date.now() - _startMs;
    // Telemeter network/timeout failures (non-blocking)
    import('./analytics/perfTracker').then(({ trackApiCall }) => {
      trackApiCall(path, init.method || 'GET', durationMs, 0, { offline: true }).catch(() => {});
    }).catch(() => {});
    throw new ApiError(
      err?.name === 'AbortError' ? translateOutsideProvider('api.timeout') : translateOutsideProvider('api.unreachable'),
      0,
      true
    );
  } finally {
    clearTimeout(timer);
  }

  const contentType = res.headers.get('content-type') || '';
  const looksJson = /\bapplication\/json\b/i.test(contentType);

  let body: any = null;
  let parseFailed = false;
  try {
    body = await res.json();
  } catch {
    // Either a legitimately empty body (204, empty 200) or a non-JSON payload.
    parseFailed = true;
  }

  // Our API only ever speaks JSON. A typed non-JSON body therefore means the
  // request never reached the backend — the usual cause in production is a
  // static host / SPA catch-all answering `/api/*` with its own HTML: a 200 +
  // index.html for GET navigations, or a 404/405 HTML error page for POSTs.
  // This must be treated as unreachable *before* the status check, so it covers
  // error codes too. Otherwise a POST /auth/login that a static host answers with a
  // 404 HTML page is thrown as a normal 404 (offline=false) and the offline
  // sign-in fallback never runs — the app looks broken even though it should
  // just work locally. A genuinely empty body (204/empty 200, no content-type)
  // is not caught here and still resolves to `null`, exactly as before.
  if (parseFailed && contentType && !looksJson) {
    if (res.status === 401 && token && !isCredentialCheckFailure(path)) {
      const currentToken = getToken();
      if (!currentToken || currentToken === token) authErrorHandler?.();
    }
    throw new ApiError(translateOutsideProvider('api.wrongAddress'), 0, true);
  }

  if (!res.ok) {
    const durationMs = Date.now() - _startMs;
    // Telemeter 5xx errors (non-blocking)
    if (res.status >= 500) {
      import('./analytics/perfTracker').then(({ trackApiCall }) => {
        trackApiCall(path, init.method || 'GET', durationMs, res.status).catch(() => {});
      }).catch(() => {});
    }
    const credentialFailure = isCredentialCheckFailure(path, body?.error);
    if (res.status === 401 && !credentialFailure) {
      const currentToken = getToken();
      if (currentToken && currentToken !== token) {
        if (!noRetry) return request<T>(path, { ...options, noRetry: true });
        throw new ApiError(body?.error || translateOutsideProvider('api.requestFailed', { status: res.status }), res.status);
      }
      if (!noRetry) {
        const refreshed = await refreshToken();
        if (refreshed) return request<T>(path, { ...options, noRetry: true });
      }
      authErrorHandler?.();
    }
    throw new ApiError(body?.error || translateOutsideProvider('api.requestFailed', { status: res.status }), res.status);
  }

  // Log slow successful calls
  const durationMs = Date.now() - _startMs;
  import('./analytics/perfTracker').then(({ trackApiCall }) => {
    trackApiCall(path, init.method || 'GET', durationMs, res.status).catch(() => {});
  }).catch(() => {});

  return body as T;
}

export const api = {
  get: <T>(path: string, opts?: { timeout?: number; noRetry?: boolean }) => request<T>(path, { method: 'GET', ...opts }),
  post: <T>(path: string, data?: unknown, opts?: { timeout?: number; noRetry?: boolean }) =>
    request<T>(path, { method: 'POST', body: data ? JSON.stringify(data) : undefined, ...opts }),
  put: <T>(path: string, data?: unknown, opts?: { timeout?: number; noRetry?: boolean }) =>
    request<T>(path, { method: 'PUT', body: data ? JSON.stringify(data) : undefined, ...opts }),
  patch: <T>(path: string, data?: unknown, opts?: { timeout?: number; noRetry?: boolean }) =>
    request<T>(path, { method: 'PATCH', body: data ? JSON.stringify(data) : undefined, ...opts }),
  del: <T>(path: string, opts?: { timeout?: number; noRetry?: boolean }) => request<T>(path, { method: 'DELETE', ...opts }),
};

/**
 * Should this failure fall back to the device's own offline path?
 *
 * Two situations are indistinguishable to the user and must behave the same:
 *
 *   - `offline`: nothing answered. No network, no hub, a phone-only shop.
 *   - a 404/405/501: something answered, but it does not implement this route.
 *     That is a static host or dev server handling `/api/*` itself, or a hub
 *     older than the app — which is routine, because the Android build and the
 *     hub update on separate schedules.
 *
 * Anything else is a hub making a decision — 401, 403, 409, 5xx — and must be
 * shown rather than papered over with a local fallback, or a shop ends up with a
 * second, divergent copy of itself built on top of the one it already had.
 *
 * Routes relying on this must not use 404 to mean "row not found"; see
 * `/auth/seller-session`, which answers 403 for an unknown cashier precisely so
 * this distinction stays sound.
 */
export function shouldFallBackOffline(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  if (err.offline || err.status === 404 || err.status === 405 || err.status === 501) return true;
  // When running in a local offline session (synthetic offline_jwt_* token with
  // no paired device token), a reachable hub rejecting unauthenticated requests
  // with 401 must route cleanly to the device's local Dexie data.
  if (err.status === 401 && isOfflineSession()) return true;
  return false;
}

/**
 * Is the Store Hub actually reachable right now?
 *
 * Intentionally does NOT gate on `navigator.onLine` because counter tablets
 * and desktops frequently connect to a LAN-only Store Hub (192.168.x.x:4000)
 * over Wi-Fi with no upstream internet access. Also validates JSON `{ ok: true }`
 * so static SPA hosts (e.g. a reverse-proxy catch-all serving HTTP 200 index.html) or
 * captive portals are never falsely classified as a live backend.
 */
export async function isServerReachable(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT);
  try {
    const res = await fetch(`${getApiBase()}/health`, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) return false;
    const ct = res.headers.get('content-type') || '';
    if (!/\bapplication\/json\b/i.test(ct)) return false;
    const body = await res.json().catch(() => null);
    return Boolean(body && body.ok === true);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
