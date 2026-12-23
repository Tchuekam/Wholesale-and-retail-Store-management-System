/**
 * How a shop finds out there is a new version of MAGIDA.
 *
 * The web app updates itself — the service worker is registered with
 * `autoUpdate`, so a browser tab always has the current build. The Android app
 * cannot: it was sideloaded from tchuekam.com and nothing tells it that a newer
 * APK exists. So it asks.
 *
 * The app fetches a small manifest published alongside the APK and compares it
 * with its own compiled-in version. If the published one is newer it offers the
 * download; Android then shows its own install prompt. A sideloaded app can
 * never install silently, and pretending otherwise would be a lie in the UI.
 *
 * Three rules govern everything here, because this runs on a till:
 *   1. It must never block or break the app. Every failure is swallowed.
 *   2. It must never nag. One dismissal silences that version for good.
 *   3. It must never touch the network on the shop's critical path — the check
 *      is throttled and always runs after the app is already usable.
 */

import { isNativeApp, getApiBase } from './serverUrl';

const LAST_CHECK_KEY = 'magida_update_checked_at';
const DISMISSED_KEY = 'magida_update_dismissed';

/** Six hours. A shop does not need to hear about a release twice in a shift. */
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** This build's version, injected from package.json at build time. */
export const APP_VERSION: string = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.1.0';
export const COMMIT_HASH: string = typeof __COMMIT_HASH__ !== 'undefined' ? __COMMIT_HASH__ : 'latest';
export const BUILD_TIME: string = typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : new Date().toISOString();

export type UpdateInfo = {
  version: string;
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

/** Stop offering this version. Any later one will still be offered. */
export function dismissUpdate(version: string) {
  writeStore(DISMISSED_KEY, version);
}

export function isDismissed(version: string): boolean {
  const dismissed = readStore(DISMISSED_KEY);
  return Boolean(dismissed && compareVersions(version, dismissed) <= 0);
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

/**
 * Look for a newer release. Resolves to null whenever there is nothing to offer.
 * Queries the configured Store Hub /downloads/manifest endpoint, falling back to /mobile/version.
 */
export async function checkForUpdate(force = false): Promise<UpdateInfo | null> {
  if (!force) {
    const last = Number(readStore(LAST_CHECK_KEY) || 0);
    if (last && Date.now() - last < CHECK_INTERVAL_MS) return null;
  }

  // 1. Fetch release manifest via the configured Store Hub / Railway backend
  //    (zero external CORS or private-repo auth issues on web & Android).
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
            isWeb: !isNativeApp(),
          };
        }
      }
    }
  } catch {
    // Continue to backend fallback
  } finally {
    clearTimeout(timer);
  }

  // 2. Fallback: query backend API /api/mobile/version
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
              isWeb: !isNativeApp(),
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

export async function forceCheckForUpdate(): Promise<UpdateInfo | null> {
  return checkForUpdate(true);
}

/**
 * Hand the APK URL to the system browser. Capacitor routes an external target
 * out to an Intent, so the download lands in the phone's Downloads and Android
 * runs its own installer — the app never sees the file and asks for no install
 * permission of its own.
 */
export function openDownload(url: string) {
  try {
    window.open(url, '_blank');
  } catch {
    window.location.href = url;
  }
}

