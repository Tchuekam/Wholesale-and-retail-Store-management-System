/**
 * MAGIDA — Release Channel Manager
 *
 * Determines which update channel this installation is on.
 * Channels: production | beta | staging | development
 *
 * Channel assignment:
 *   - Default: 'production'
 *   - Beta: set by admin via remote config target_ids list for this install_id
 *   - Staging: set manually (developer builds only)
 *   - Development: auto-set when import.meta.env.DEV is true
 */

export type ReleaseChannel = 'production' | 'beta' | 'staging' | 'development';

const CHANNEL_KEY = 'magida_release_channel';

const CHANNEL_MANIFESTS: Record<ReleaseChannel, string> = {
  production: 'https://tchuekam.com/downloads/magida/latest.json',
  beta: 'https://tchuekam.com/downloads/magida/beta/latest.json',
  staging: 'https://tchuekam.com/downloads/magida/staging/latest.json',
  development: 'https://tchuekam.com/downloads/magida/beta/latest.json',
};

const CHANNEL_APK_URLS: Record<ReleaseChannel, string> = {
  production: 'https://tchuekam.com/downloads/magida/MAGIDA-latest.apk',
  beta: 'https://tchuekam.com/downloads/magida/beta/MAGIDA-latest.apk',
  staging: 'https://tchuekam.com/downloads/magida/staging/MAGIDA-latest.apk',
  development: 'https://tchuekam.com/downloads/magida/beta/MAGIDA-latest.apk',
};

export function getReleaseChannel(): ReleaseChannel {
  if (import.meta.env.DEV) return 'development';
  try {
    const stored = localStorage.getItem(CHANNEL_KEY) as ReleaseChannel | null;
    if (stored && Object.keys(CHANNEL_MANIFESTS).includes(stored)) {
      return stored;
    }
  } catch {}
  return 'production';
}

export function setReleaseChannel(channel: ReleaseChannel): void {
  try {
    localStorage.setItem(CHANNEL_KEY, channel);
  } catch {}
}

export function getManifestUrl(): string {
  return CHANNEL_MANIFESTS[getReleaseChannel()];
}

export function getApkDownloadUrl(source = 'app'): string {
  const channel = getReleaseChannel();
  const base = CHANNEL_APK_URLS[channel];
  // Route through our download-tracking proxy
  const proxyBase = '/api/downloads/magida.apk';
  return `${proxyBase}?source=${source}&channel=${channel}`;
}

export function isPreReleaseChannel(): boolean {
  const ch = getReleaseChannel();
  return ch === 'beta' || ch === 'staging' || ch === 'development';
}
