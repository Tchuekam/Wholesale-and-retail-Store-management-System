/**
 * Where the API lives.
 *
 * On the web the answer is trivial: nginx proxies `/api` on the same domain, so
 * a relative path is correct and needs no configuration.
 *
 * In the Android app there is no same domain. The bundled assets are served by
 * the WebView from its own origin, so `/api` points at the app itself and finds
 * nothing. The APK therefore has to be told the absolute address of the shop's
 * server — and it has to be told at runtime, not at build time, or every shop
 * (and every server move) would need its own rebuild of the same app.
 *
 * Resolution order:
 *   1. an address saved on this device, entered on the sign-in screen
 *   2. VITE_API_URL, if one was compiled in
 *   3. `/api`, the same-origin web default
 */

const STORAGE_KEY = 'api_base_url';

/** Compiled-in default. Empty on a normal build. */
const BUILD_DEFAULT = (import.meta.env.VITE_API_URL as string | undefined)?.trim() || '';

/** Running inside the Android/iOS shell rather than a browser tab. */
export function isNativeApp(): boolean {
  return Boolean((window as any).Capacitor?.isNativePlatform?.());
}

/**
 * Turn what a shopkeeper actually types into a usable base URL.
 *
 * `myshop.up.railway.app` → `https://myshop.up.railway.app/api`
 * `192.168.1.50:4000`     → `http://192.168.1.50:4000/api`   (a LAN box has no certificate)
 *
 * Returns null if it cannot be made into a URL at all, so the caller can say so
 * rather than saving something that will only fail later at sign-in.
 */
export function normalizeServerUrl(raw: string): string | null {
  let text = raw.trim();
  if (!text) return null;

  // Reject unsupported URI protocols (file://, ftp://, javascript:, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(text) && !/^https?:\/\//i.test(text)) {
    return null;
  }

  const hadExplicitScheme = /^https?:\/\//i.test(text);
  if (!hadExplicitScheme) {
    const looksLocal = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[?[a-f0-9:]+\]?)(:\d+)?(\/|$)/i.test(text);
    text = (looksLocal ? 'http://' : 'https://') + text;
  }

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!url.hostname) return null;

  // Strict protocol security: only HTTP and HTTPS allowed
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }

  // Validate port range if specified
  if (url.port) {
    const portNum = Number(url.port);
    if (isNaN(portNum) || portNum <= 0 || portNum > 65535) {
      return null;
    }
  }

  // Local IP addresses, IPv6 loopback, and localhost default to HTTP when no scheme was typed,
  // while preserving an explicit https:// chosen by shops running TLS on their LAN hub.
  const isLocalHost =
    url.hostname === 'localhost' ||
    url.hostname === '127.0.0.1' ||
    url.hostname === '::1' ||
    url.hostname === '[::1]' ||
    /^192\.168\./.test(url.hostname) ||
    /^10\./.test(url.hostname) ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(url.hostname);

  const protocol = hadExplicitScheme ? url.protocol : (isLocalHost ? 'http:' : url.protocol);

  // If local host and no port specified (and not explicit https://), default to 4000
  let port = url.port;
  if (!port && isLocalHost && protocol === 'http:' && !text.includes(':80') && !text.includes(':443')) {
    port = '4000';
  }

  let path = url.pathname.replace(/\/+$/, '');
  // `/api` is a detail of this backend, not something a shopkeeper should have to know
  if (!/\/api$/i.test(path)) path = `${path}/api`;

  const hostWithPort = port ? `${url.hostname}:${port}` : url.hostname;
  return `${protocol}//${hostWithPort}${path}`;
}

/** The address the app should call right now. */
export function getApiBase(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return saved;
  } catch {
    // Private-mode storage failures must not take the app down.
  }
  return BUILD_DEFAULT || '/api';
}

/** The saved override, or null when the app is running on its default. */
export function getSavedServerUrl(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Save a normalized base URL, or pass null to fall back to the default. */
export function setServerUrl(base: string | null) {
  try {
    if (base) localStorage.setItem(STORAGE_KEY, base);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore — the app still works for this session.
  }
}

/**
 * True when the app cannot possibly reach a server until someone types an
 * address: a native build with nothing saved and nothing compiled in. The
 * sign-in screen opens the server field for them rather than letting them fail
 * a login first and guess why.
 */
export function needsServerUrl(): boolean {
  return isNativeApp() && !getSavedServerUrl() && !BUILD_DEFAULT;
}

/** Does a real Magida Hub actually answer at this address? Used by "Test connection". */
export async function testServerUrl(base: string, timeoutMs = 8000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/health`, { method: 'GET', signal: controller.signal, cache: 'no-store' });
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
