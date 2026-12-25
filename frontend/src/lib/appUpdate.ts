/**
 * How a shop finds out there is a new version of MAGIDA and applies it cleanly.
 *
 * - On Web / PWA (`!isNativeApp()`): checks the waiting Service Worker AND the
 *   live Store Hub `/api/health` (`version` + `commit`). Clicking Update activates
 *   the waiting Service Worker (`SKIP_WAITING`), clears stale Workbox precaches if
 *   needed (never touching IndexedDB / Dexie offline sales or auth), and reloads
 *   into the latest build. It NEVER downloads an Android `.apk` file on desktop/web.
 *
 * - On Native Android (`isNativeApp()`): fetches the release manifest published
 *   by the Store Hub (`/api/downloads/manifest` with fallback `/api/mobile/version`)
 *   and opens the APK URL in the system browser so Android runs its own installer.
 */

import { isNativeApp, getApiBase } from './serverUrl';

const LAST_CHECK_KEY = 'magida_update_checked_at';
const DISMISSED_KEY = 'magida_update_dismissed';

/** Six hours for passive background checks; manual checks always bypass this throttle. */
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** This build's version & commit, injected from package.json / Git at build time. */
export const APP_VERSION: string = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.1.0';
export const COMMIT_HASH: string = typeof __COMMIT_HASH__ !== 'undefined' ? __COMMIT_HASH__ : 'prod';
export const BUILD_TIME: string = typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : new Date().toISOString();

const PLACEHOLDER_COMMITS = new Set(['', 'unknown', 'latest', 'prod', 'dev', 'local']);

/** Format a commit hash cleanly to 7 chars for UI display & comparison. */
export function shortCommit(raw: string | null | undefined): string {
  const s = String(raw || '').trim();
  if (!s) return 'prod';
  if (PLACEHOLDER_COMMITS.has(s.toLowerCase())) return s.toLowerCase();
  return s.slice(0, 7).toLowerCase();
}

function isRealCommit(raw: string | null | undefined): boolean {
  const s = shortCommit(raw);
  return /^[0-9a-f]{7}$/i.test(s);
}

export type UpdateInfo = {
  version: string;
  commit?: string;
  url: string;
  notes?: string;
  size?: string;
  isWeb?: boolean;
};

/**
 * Compare two dotted version strings. Returns >0 when `a` is newer.
 * Non-numeric junk sorts as 0 rather than NaN, so a malformed manifest is
 * treated as "not newer" instead of triggering a phantom update.
 */
export function compareVersions(a: string, b: string): number {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

function readStore(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStore(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable in private mode. Losing the throttle is fine.
  }
}

/** Stop offering this version/commit passively. Any later release will still be offered. */
export function dismissUpdate(version: string) {
  writeStore(DISMISSED_KEY, version);
}

export function isDismissed(version: string): boolean {
  const dismissed = readStore(DISMISSED_KEY);
  if (!dismissed) return false;
  if (dismissed === version) return true;
  return compareVersions(version, dismissed) <= 0;
}

/** Resolve relative download URLs against the configured Store Hub origin (important on Capacitor). */
function resolveDownloadUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const apiBase = getApiBase();
  if (/^https?:\/\//i.test(apiBase)) {
    try {
      return new URL(trimmed, new URL(apiBase).origin).toString();
    } catch {}
  }
  return trimmed;
}

/** Ask all registered Service Workers to poll for a fresh sw.js and report whether one is waiting. */
async function probeServiceWorkerUpdate(): Promise<boolean> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return false;
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    let hasWaiting = Boolean((window as any).__magidaSwUpdateReady);
    for (const reg of regs) {
      if (reg.waiting) {
        hasWaiting = true;
        continue;
      }
      await reg.update().catch(() => {});
      if (reg.waiting) {
        hasWaiting = true;
        continue;
      }
      // If a brand-new SW just started installing, wait briefly (max 2.5s) for it to reach 'installed'
      const installing = reg.installing;
      if (installing) {
        const becameWaiting = await new Promise<boolean>((resolve) => {
          const timeout = setTimeout(() => resolve(Boolean(reg.waiting)), 2500);
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed') {
              clearTimeout(timeout);
              resolve(Boolean(reg.waiting || navigator.serviceWorker.controller));
            } else if (installing.state === 'redundant') {
              clearTimeout(timeout);
              resolve(false);
            }
          });
        });
        if (becameWaiting) hasWaiting = true;
      }
    }
    if (hasWaiting) {
      (window as any).__magidaSwUpdateReady = true;
    }
    return hasWaiting;
  } catch {
    return Boolean((window as any).__magidaSwUpdateReady);
  }
}

/**
 * Check for a newer Web / PWA deployment via Service Worker + live `/api/health`.
 */
async function checkWebUpdate(force: boolean): Promise<UpdateInfo | null> {
  const swWaiting = await probeServiceWorkerUpdate();

  let serverVersion = '';
  let serverCommit = '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${getApiBase()}/health?t=${Date.now()}`, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      serverVersion = String(data?.version || res.headers.get('x-app-version') || '').trim();
      serverCommit = shortCommit(data?.commit || res.headers.get('x-commit-sha') || '');
      writeStore(LAST_CHECK_KEY, String(Date.now()));
    }
  } catch {
    // Offline or unreachable — fall back to SW state only
  } finally {
    clearTimeout(timer);
  }

  const versionNewer = Boolean(serverVersion && compareVersions(serverVersion, APP_VERSION) > 0);
  const runningCommit = shortCommit(COMMIT_HASH);
  const commitChanged = Boolean(
    isRealCommit(serverCommit) &&
      (!isRealCommit(runningCommit) || serverCommit !== runningCommit)
  );

  if (swWaiting || versionNewer || commitChanged) {
    const displayVersion = serverVersion || APP_VERSION;
    const dismissToken = commitChanged ? `${displayVersion}#${serverCommit}` : displayVersion;
    if (force || !isDismissed(dismissToken)) {
      return {
        version: displayVersion,
        commit: isRealCommit(serverCommit) ? serverCommit : undefined,
        url: '',
        isWeb: true,
      };
    }
  }

  return null;
}

/**
 * Check for a newer Native Android APK release.
 */
async function checkNativeUpdate(force: boolean): Promise<UpdateInfo | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const manifestEndpoint = `${getApiBase()}/downloads/manifest?t=${Date.now()}`;
    const res = await fetch(manifestEndpoint, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (res.ok) {
      const manifest = await res.json();
      writeStore(LAST_CHECK_KEY, String(Date.now()));

      const version = String(manifest?.versionName || manifest?.version || '');
      const url = resolveDownloadUrl(String(manifest?.url || manifest?.downloadUrl || ''));
      if (version && url && compareVersions(version, APP_VERSION) > 0) {
        if (force || !isDismissed(version)) {
          return {
            version,
            url,
            notes: manifest?.notes ? String(manifest.notes) : undefined,
            size: manifest?.size ? String(manifest.size) : undefined,
            isWeb: false,
          };
        }
      }
    }
  } catch {
    // Continue to backend fallback
  } finally {
    clearTimeout(timer);
  }

  try {
    const apiBase = getApiBase();
    if (apiBase && apiBase !== '/api') {
      const apiRes = await fetch(`${apiBase}/mobile/version?t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (apiRes.ok) {
        const apiData = await apiRes.json();
        const v = String(apiData?.latestVersion || '');
        const u = resolveDownloadUrl(String(apiData?.downloadUrl || apiData?.latestApkUrl || ''));
        if (v && u && compareVersions(v, APP_VERSION) > 0) {
          if (force || !isDismissed(v)) {
            return {
              version: v,
              url: u,
              notes: apiData?.releaseNotes,
              isWeb: false,
            };
          }
        }
      }
    }
  } catch {
    // Silent
  }

  return null;
}

/**
 * Look for a newer release. Resolves to null whenever there is nothing to offer.
 */
export async function checkForUpdate(force = false): Promise<UpdateInfo | null> {
  if (!force) {
    const last = Number(readStore(LAST_CHECK_KEY) || 0);
    if (last && Date.now() - last < CHECK_INTERVAL_MS && !(window as any).__magidaSwUpdateReady) {
      return null;
    }
  }

  if (isNativeApp()) {
    return checkNativeUpdate(force);
  }
  return checkWebUpdate(force);
}

export async function forceCheckForUpdate(): Promise<UpdateInfo | null> {
  return checkForUpdate(true);
}

/**
 * Hand the APK URL to the system browser (Native Android only).
 */
export function openDownload(url: string) {
  try {
    window.open(url, '_blank');
  } catch {
    window.location.href = url;
  }
}

/**
 * Activate any waiting Service Worker, purge stale Workbox precaches if needed
 * (never touching IndexedDB / Dexie or localStorage), and reload cleanly into
 * the latest deployed web build.
 */
export async function applyWebUpdate(): Promise<void> {
  if (typeof window === 'undefined') return;
  let reloading = false;
  const doReload = () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  };

  try {
    if ('serviceWorker' in navigator) {
      // Listen for the new SW taking control, then reload immediately
      navigator.serviceWorker.addEventListener('controllerchange', doReload, { once: true });

      const regs = await navigator.serviceWorker.getRegistrations();
      let signaledWaiting = false;

      for (const reg of regs) {
        if (!reg.waiting) {
          await reg.update().catch(() => {});
        }
        if (reg.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          signaledWaiting = true;
        }
      }

      if (signaledWaiting) {
        const applySw = (window as any).__magidaApplySwUpdate;
        if (typeof applySw === 'function') {
          try {
            await Promise.race([
              Promise.resolve(applySw()),
              new Promise((r) => setTimeout(r, 1500)),
            ]);
          } catch {}
        } else {
          await new Promise((r) => setTimeout(r, 1500));
        }
      }

      // If controllerchange hasn't reloaded yet (e.g. stale SW cache without a waiting worker),
      // clear only Workbox/app-shell caches & unregister stale SWs so the reload fetches fresh HTML/JS.
      if (!reloading) {
        for (const reg of regs) {
          await reg.unregister().catch(() => {});
        }
        if ('caches' in window) {
          const keys = await caches.keys().catch(() => [] as string[]);
          await Promise.all(
            keys
              .filter((k) => /workbox|precache|magida/i.test(k) && !/vision-models|google-fonts/i.test(k))
              .map((k) => caches.delete(k).catch(() => false))
          );
        }
      }
    }
  } catch {
    // Always fall through to reload so the user is never stuck
  }

  doReload();
}

/**
 * Apply an update appropriately for the current platform:
 * - Native Android: downloads the APK via the system browser.
 * - Web / PWA: activates the latest Service Worker and reloads the app.
 */
export async function applyUpdate(info?: UpdateInfo | null): Promise<void> {
  if (isNativeApp() && info?.url) {
    openDownload(info.url);
    return;
  }
  await applyWebUpdate();
}

