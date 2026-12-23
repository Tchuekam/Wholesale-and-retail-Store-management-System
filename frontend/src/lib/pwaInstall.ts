/**
 * MAGIDA — Web App (PWA) Installation & Direct Android APK Download Manager.
 *
 * Captures the browser's `beforeinstallprompt` event as early as possible so
 * visitors opening the hosted web link can install MAGIDA as a full-screen
 * standalone app (zero browser URL bar, 100% offline-first) in one tap, or
 * download the signed Android APK directly from the same origin.
 */

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export type InstallPlatform = 'android' | 'ios' | 'desktop';

export interface PwaInstallState {
  /** True when already running as an installed PWA or native Capacitor app. */
  installed: boolean;
  /** True when the browser exposed a native one-tap install prompt. */
  canPrompt: boolean;
  /** True when the user accepted installation during this session. */
  justInstalled: boolean;
  platform: InstallPlatform;
}

const DISMISS_KEY = 'magida_install_banner_dismissed_at';
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000; // Re-offer softly after 7 days

export const APP_APK_PATH = '/downloads/MAGIDA-latest.apk';
export const APP_MANIFEST_PATH = '/downloads/latest.json';

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let initialized = false;
let justInstalled = false;
const listeners = new Set<(state: PwaInstallState) => void>();

export function isNativeCapacitorApp(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as any).Capacitor;
  if (typeof cap?.isNativePlatform === 'function') {
    return Boolean(cap.isNativePlatform());
  }
  return Boolean(cap?.isNative);
}

export function isStandaloneApp(): boolean {
  if (typeof window === 'undefined') return false;
  if (isNativeCapacitorApp()) return true;
  if ((window.navigator as any)?.standalone === true) return true;
  try {
    if (window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.matchMedia('(display-mode: fullscreen)').matches) return true;
    if (window.matchMedia('(display-mode: window-controls-overlay)').matches) return true;
  } catch {}
  return false;
}

export function detectInstallPlatform(): InstallPlatform {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'android';
  // iPadOS 13+ reports MacIntel with touch points
  if (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)) {
    return 'ios';
  }
  return 'desktop';
}

export function getPwaInstallState(): PwaInstallState {
  return {
    installed: isStandaloneApp(),
    canPrompt: deferredPrompt !== null,
    justInstalled,
    platform: detectInstallPlatform(),
  };
}

function notify() {
  const state = getPwaInstallState();
  listeners.forEach((fn) => {
    try {
      fn(state);
    } catch {}
  });
}

/** Register global PWA install listeners once at app startup. */
export function initPwaInstall(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener('beforeinstallprompt', (event: Event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    justInstalled = true;
    notify();
  });

  try {
    window.matchMedia('(display-mode: standalone)').addEventListener('change', notify);
  } catch {}
}

export function subscribePwaInstall(listener: (state: PwaInstallState) => void): () => void {
  initPwaInstall();
  listeners.add(listener);
  listener(getPwaInstallState());
  return () => {
    listeners.delete(listener);
  };
}

export async function promptPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredPrompt) return 'unavailable';
  const promptEvent = deferredPrompt;
  deferredPrompt = null;
  notify();
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice.outcome === 'accepted') {
      justInstalled = true;
      notify();
    }
    return choice.outcome;
  } catch {
    return 'unavailable';
  }
}

export function isInstallBannerDismissed(): boolean {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    if (!raw) return false;
    const at = Number(raw);
    return Number.isFinite(at) && Date.now() - at < DISMISS_TTL_MS;
  } catch {
    return false;
  }
}

export function dismissInstallBanner(): void {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {}
}

export interface ApkReleaseInfo {
  versionName: string;
  size?: string;
  minAndroid?: string;
  url: string;
}

/**
 * Fetch metadata for the Android APK hosted on the same origin (falling back
 * cleanly to default download path when offline or un-staged).
 */
export async function fetchApkReleaseInfo(): Promise<ApkReleaseInfo> {
  const fallback: ApkReleaseInfo = {
    versionName: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '1.5.0',
    minAndroid: '5.1',
    url: APP_APK_PATH,
  };
  for (const manifestUrl of [APP_MANIFEST_PATH, '/api/downloads/manifest']) {
    try {
      const res = await fetch(manifestUrl, { cache: 'no-store' });
      if (!res.ok) continue;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) continue;
      const data = await res.json();
      const versionName = data?.versionName || data?.version;
      if (!versionName) continue;
      return {
        versionName: String(versionName),
        size: typeof data.size === 'string' ? data.size : undefined,
        minAndroid: typeof data.minAndroid === 'string' ? data.minAndroid : '5.1',
        url: typeof data.url === 'string' && data.url.trim() ? data.url : APP_APK_PATH,
      };
    } catch {
      continue;
    }
  }
  return fallback;
}
