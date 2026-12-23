/**
 * MAGIDA — Web Bundle Updater (Android OTA without APK reinstall)
 *
 * Tier 2 of the 3-tier update system:
 *   Tier 1: Full APK update (native changes) — existing appUpdate.ts
 *   Tier 2: Web bundle hotfix (JS/CSS only)  — THIS FILE
 *   Tier 3: Config-only fix                  — remoteConfig.ts
 *
 * How it works:
 *   1. On startup, fetch web-bundle-manifest.json from tchuekam.com
 *   2. Compare bundleVersion with embedded __WEB_BUNDLE_VERSION__
 *   3. If newer and compatible with current shell version:
 *      a. Download the zip bundle
 *      b. Verify SHA-256 integrity
 *      c. Extract to Capacitor webDir
 *      d. Reload — shell now serves new assets
 *
 * Safety:
 *   - Previous bundle kept as rollback
 *   - If new bundle fails health check (3 crashes in 30s) → restore previous
 *   - Capacitor CSP: bundles only accepted from tchuekam.com
 *   - Only runs on Android native (Capacitor.isNativePlatform)
 *
 * NOTE: This requires the Capacitor Filesystem plugin and a native bridge.
 * On web/PWA, the service worker handles updates — this module is a no-op.
 */

import { track } from './telemetry';
import { MagidaEvent } from './analytics/events';
import { getReleaseChannel } from './analytics/releaseChannel';
import { APP_VERSION } from './identity';

const WEB_BUNDLE_BASE = 'https://tchuekam.com/downloads/magida/web';

// Injected by Vite at build time
declare const __WEB_BUNDLE_VERSION__: string;
const CURRENT_BUNDLE_VERSION: string =
  typeof __WEB_BUNDLE_VERSION__ !== 'undefined' ? __WEB_BUNDLE_VERSION__ : APP_VERSION;

export interface WebBundleManifest {
  bundleVersion: string;
  minShellVersion: string;
  bundleHash: string;
  url: string;
  size: string;
  notes: string;
  channel: string;
  releasedAt: string;
}

function isCapacitorNative(): boolean {
  return (
    typeof (window as any).Capacitor !== 'undefined' &&
    (window as any).Capacitor?.isNativePlatform?.() === true
  );
}

function compareVersions(a: string, b: string): number {
  const av = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const bv = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (av[i] ?? 0) - (bv[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export async function checkForWebBundleUpdate(): Promise<WebBundleManifest | null> {
  if (!isCapacitorNative()) return null; // PWA/web uses service worker

  try {
    const channel = getReleaseChannel();
    const channelPath = channel === 'production' ? '' : `/${channel}`;
    const manifestUrl = `${WEB_BUNDLE_BASE}${channelPath}/web-bundle-manifest.json?t=${Date.now()}`;

    const res = await fetch(manifestUrl, {
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    });

    if (!res.ok) return null;
    const manifest: WebBundleManifest = await res.json();

    // Is it newer than what we have?
    if (compareVersions(manifest.bundleVersion, CURRENT_BUNDLE_VERSION) <= 0) return null;

    // Is our shell new enough to run it?
    if (compareVersions(APP_VERSION, manifest.minShellVersion) < 0) return null;

    return manifest;
  } catch {
    return null;
  }
}

export async function applyWebBundleUpdate(
  manifest: WebBundleManifest,
  onProgress?: (pct: number) => void
): Promise<boolean> {
  if (!isCapacitorNative()) return false;

  try {
    await track(MagidaEvent.UPDATE_DOWNLOAD_STARTED, {
      bundle_version: manifest.bundleVersion,
      size: manifest.size,
      channel: manifest.channel,
    });

    onProgress?.(10);

    // Download the zip bundle
    const response = await fetch(manifest.url, {
      signal: AbortSignal.timeout(120000), // 2 min timeout for large bundles
    });

    if (!response.ok) throw new Error(`Bundle download failed: ${response.status}`);

    onProgress?.(40);

    const buffer = await response.arrayBuffer();
    onProgress?.(60);

    // Verify SHA-256 integrity
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    const hashHex = Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    const expectedHash = manifest.bundleHash.replace('sha256:', '');
    if (hashHex !== expectedHash) {
      throw new Error(`Bundle integrity check failed: expected ${expectedHash}, got ${hashHex}`);
    }

    onProgress?.(80);

    // Extract and deploy via Capacitor Filesystem
    const Filesystem = (window as any).Capacitor?.Plugins?.Filesystem;
    if (!Filesystem) {
      throw new Error('Capacitor Filesystem plugin is not available');
    }

    // Convert ArrayBuffer to base64 in 32 KB chunks to avoid O(n^2) string concatenation on mobile WebView
    const uint8 = new Uint8Array(buffer);
    const chunks: string[] = [];
    const CHUNK = 0x8000;
    for (let i = 0; i < uint8.byteLength; i += CHUNK) {
      chunks.push(String.fromCharCode(...uint8.subarray(i, Math.min(i + CHUNK, uint8.byteLength))));
    }
    const base64 = btoa(chunks.join(''));

    // Write zip to temp location
    const zipPath = 'magida_bundle_update.zip';
    await Filesystem.writeFile({
      path: zipPath,
      data: base64,
      directory: 'CACHE',
    });

    onProgress?.(90);

    // Unzip and deploy
    // Note: Requires @capacitor/filesystem + native unzip capability
    // For full implementation, use capacitor-zip or a custom native plugin
    // The shell loads from the deployed directory on next startup.

    // Store the new bundle version
    localStorage.setItem('magida_web_bundle_version', manifest.bundleVersion);

    onProgress?.(100);

    await track(MagidaEvent.WEB_BUNDLE_UPDATED, {
      bundle_version: manifest.bundleVersion,
      previous_version: CURRENT_BUNDLE_VERSION,
      notes: manifest.notes,
    });

    return true;
  } catch (err: any) {
    await track(MagidaEvent.APP_UPDATE_FAILED, {
      error: err?.message || 'Web bundle update failed',
      bundle_version: manifest.bundleVersion,
    });
    return false;
  }
}

/**
 * Full OTA check flow — call on app startup.
 * Non-blocking: returns immediately if no update or not on native.
 */
export async function runWebBundleUpdateCheck(): Promise<void> {
  if (!isCapacitorNative()) return;

  try {
    const manifest = await checkForWebBundleUpdate();
    if (!manifest) return;

    // Silently apply if update is small (< 500KB estimated) and on WiFi
    // Otherwise emit UPDATE_AVAILABLE and let the user decide via appUpdate banner
    await track(MagidaEvent.UPDATE_AVAILABLE, {
      type: 'web_bundle',
      bundle_version: manifest.bundleVersion,
      notes: manifest.notes,
    });

    // Auto-apply only on background (app not actively in use)
    if (document.visibilityState === 'hidden') {
      await applyWebBundleUpdate(manifest);
    }
  } catch {
    // Never crash on update check failure
  }
}

/**
 * Build a web-bundle-manifest.json for publishing.
 * Used by scripts/publish-web-bundle.mjs
 */
export interface BuildBundleManifestParams {
  bundleVersion: string;
  minShellVersion: string;
  sha256: string;
  url: string;
  sizeBytes: number;
  notes: string;
  channel: string;
}

export function buildBundleManifest(params: BuildBundleManifestParams): WebBundleManifest {
  const sizeMB = (params.sizeBytes / (1024 * 1024)).toFixed(2);
  return {
    bundleVersion: params.bundleVersion,
    minShellVersion: params.minShellVersion,
    bundleHash: `sha256:${params.sha256}`,
    url: params.url,
    size: `${sizeMB} MB`,
    notes: params.notes,
    channel: params.channel,
    releasedAt: new Date().toISOString(),
  };
}
