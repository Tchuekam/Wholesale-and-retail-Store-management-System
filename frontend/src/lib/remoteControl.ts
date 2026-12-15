import { getJsonMeta, setJsonMeta, getMeta, setMeta } from '../db/dexie';
import { CLOUD_TELEMETRY_DISABLED, SUPABASE_URL, SUPABASE_ANON_KEY, fetchCloud } from './cloudConfig';
import { getApiBase } from './serverUrl';
import { applyRemoteConfig } from './analytics/remoteConfig';
import { applyRemoteBroadcasts } from './broadcasts';

export interface AppControlConfig {
  mode: 'free' | 'freemium' | 'paid_enforced';
  allow_offline_days: number;
  paywall_title: string;
  paywall_message: string;
  paywall_url: string;
  features: {
    ai_copilot: boolean;
    multi_till_sync: boolean;
    cloud_backup: boolean;
    unlimited_products: boolean;
    unlimited_sales: boolean;
  };
  last_checked_at: string;
}

export interface ClientBlockState {
  blocked: boolean;
  blocked_reason: string | null;
  store_suspended: boolean;
  store_suspended_reason: string | null;
}

const CONFIG_META_KEY = 'app_control_config';
const LAST_HEARTBEAT_KEY = 'last_supabase_heartbeat';

const DEFAULT_CONFIG: AppControlConfig = {
  mode: 'free',
  allow_offline_days: 30,
  paywall_title: 'Upgrade to Magida Pro',
  paywall_message: 'Keep selling seamlessly with unlimited cloud sync and advanced intelligence.',
  paywall_url: 'https://tchuekam.com',
  features: {
    ai_copilot: true,
    multi_till_sync: true,
    cloud_backup: true,
    unlimited_products: true,
    unlimited_sales: true,
  },
  last_checked_at: new Date().toISOString(),
};

let inMemoryConfig: AppControlConfig = DEFAULT_CONFIG;
let _blockState: ClientBlockState = {
  blocked: false,
  blocked_reason: null,
  store_suspended: false,
  store_suspended_reason: null,
};

export function getClientBlockState(): ClientBlockState {
  return _blockState;
}

function emitControlUpdated() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('magida:control-updated'));
  }
}

export async function getAppControlConfig(): Promise<AppControlConfig> {
  const cached = await getJsonMeta<AppControlConfig>(CONFIG_META_KEY);
  if (cached) {
    inMemoryConfig = cached;
    return cached;
  }
  return inMemoryConfig;
}

/**
 * Checks if a specific feature is enabled under the current control policy.
 */
export async function isFeatureEnabled(feature: keyof AppControlConfig['features']): Promise<boolean> {
  const config = await getAppControlConfig();
  if (config.mode === 'free') return true;
  return config.features[feature] ?? true;
}

/**
 * Checks if subscription paywall is enforced for this device.
 */
export async function isPaywallEnforced(): Promise<boolean> {
  const config = await getAppControlConfig();
  if (config.mode === 'free') return false;

  if (config.mode === 'paid_enforced') {
    const lastChecked = new Date(config.last_checked_at).getTime();
    const now = Date.now();
    const daysSinceCheck = (now - lastChecked) / (1000 * 60 * 60 * 24);

    if (daysSinceCheck > config.allow_offline_days) {
      return true;
    }
  }

  return false;
}

/**
 * Send a live Web/Mobile client heartbeat directly to the Magida Hub backend
 * and apply returned platform controls (maintenance, blocks, broadcasts).
 */
export async function sendNativeHeartbeat(
  storeInfo?: { id?: number; name?: string; email?: string },
  userInfo?: { id?: number; name?: string; role?: string },
  currentScreen?: string
): Promise<void> {
  try {
    const { getDeviceMetadata } = await import('./identity');
    const meta = getDeviceMetadata();

    let pendingSyncCount = 0;
    let errorCount24h = 0;
    let syncSuccessCount = 0;
    let syncFailCount = 0;

    try {
      const { db } = await import('../db/dexie');
      const since24h = new Date(Date.now() - 86400_000).toISOString();

      const [pendingSales, pendingOutbox, errors24, syncEvents] = await Promise.all([
        db.salesQueue.where('status').equals('pending').count(),
        db.outboxQueue.where('status').equals('pending').count(),
        db.errorEvents.filter((e) => e.created_at > since24h).count(),
        db.telemetryEvents
          .filter((e) => (e.event === 'sync_completed' || e.event === 'sync_failed') && e.created_at > since24h)
          .toArray(),
      ]);

      pendingSyncCount = pendingSales + pendingOutbox;
      errorCount24h = errors24;
      syncSuccessCount = syncEvents.filter((e) => e.event === 'sync_completed').length;
      syncFailCount = syncEvents.filter((e) => e.event === 'sync_failed').length;
    } catch {}

    const totalSyncs = syncSuccessCount + syncFailCount;
    const syncRate = totalSyncs > 0 ? syncSuccessCount / totalSyncs : 1.0;
    const errorPenalty = Math.min(errorCount24h / 10, 1.0);
    const healthScore = Math.round(syncRate * 40) + Math.round((1 - errorPenalty) * 30) + 30;

    let savedDeviceId = meta.device_id;
    if (!savedDeviceId) {
      try {
        savedDeviceId = localStorage.getItem('dexie_device_id') || null;
      } catch {}
    }

    const res = await fetchCloud(`${getApiBase()}/telemetry/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        install_id: meta.install_id,
        device_id: savedDeviceId,
        session_id: meta.session_id,
        store_id: storeInfo?.id ?? (meta.store_id ? Number(meta.store_id) : null),
        user_id: userInfo?.id ?? (meta.user_id ? Number(meta.user_id) : null),
        user_name: userInfo?.name ?? null,
        user_role: userInfo?.role ?? null,
        platform: meta.platform,
        app_version: meta.app_version,
        commit_hash: meta.commit_hash,
        screen: currentScreen || (typeof window !== 'undefined' ? window.location.pathname : null),
        language: meta.language,
        timezone: meta.timezone,
        screen_resolution:
          meta.screen_width && meta.screen_height ? `${meta.screen_width}x${meta.screen_height}` : null,
        online: typeof navigator !== 'undefined' ? navigator.onLine : true,
        pending_sync_count: pendingSyncCount,
        error_count_24h: errorCount24h,
        health_score: healthScore,
      }),
    });

    if (!res.ok) return;
    const body = await res.json();
    const ctrl = body?.control;
    if (!ctrl || typeof ctrl !== 'object') return;

    _blockState = {
      blocked: Boolean(ctrl.blocked),
      blocked_reason: ctrl.blocked_reason || null,
      store_suspended: Boolean(ctrl.store_suspended),
      store_suspended_reason: ctrl.store_suspended_reason || null,
    };

    if (ctrl.remote_config && typeof ctrl.remote_config === 'object') {
      applyRemoteConfig(ctrl.remote_config);
    }

    if (ctrl.app_control && typeof ctrl.app_control === 'object') {
      const remote = ctrl.app_control;
      const newConfig: AppControlConfig = {
        mode: remote.mode || 'free',
        allow_offline_days: remote.allow_offline_days || 30,
        paywall_title: remote.paywall_title || DEFAULT_CONFIG.paywall_title,
        paywall_message: remote.paywall_message || DEFAULT_CONFIG.paywall_message,
        paywall_url: remote.paywall_url || DEFAULT_CONFIG.paywall_url,
        features: {
          ai_copilot: remote.features?.ai_copilot ?? true,
          multi_till_sync: remote.features?.multi_till_sync ?? true,
          cloud_backup: remote.features?.cloud_backup ?? true,
          unlimited_products: remote.features?.unlimited_products ?? true,
          unlimited_sales: remote.features?.unlimited_sales ?? true,
        },
        last_checked_at: new Date().toISOString(),
      };
      inMemoryConfig = newConfig;
      setJsonMeta(CONFIG_META_KEY, newConfig).catch(() => {});
    }

    if (Array.isArray(ctrl.broadcasts)) {
      await applyRemoteBroadcasts(ctrl.broadcasts);
    }

    emitControlUpdated();
  } catch {
    // Non-blocking — offline or unreachable Hub must never stall the app
  }
}

/**
 * Sync remote control configuration and heartbeat installation (native Hub + optional Supabase).
 */
export async function syncRemoteControl(
  storeInfo?: { id?: number; name?: string; email?: string },
  userInfo?: { id?: number; name?: string; role?: string }
): Promise<AppControlConfig> {
  // Always report live heartbeat to the Magida Hub backend
  await sendNativeHeartbeat(storeInfo, userInfo);

  if (CLOUD_TELEMETRY_DISABLED || !navigator.onLine) {
    return getAppControlConfig();
  }

  try {
    // Optional Supabase remote config sync if configured
    const res = await fetchCloud(`${SUPABASE_URL}/rest/v1/app_control?select=*&limit=1`, {
      method: 'GET',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
    });

    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const remote = data[0];
        const newConfig: AppControlConfig = {
          mode: remote.mode || 'free',
          allow_offline_days: remote.allow_offline_days || 30,
          paywall_title: remote.paywall_title || DEFAULT_CONFIG.paywall_title,
          paywall_message: remote.paywall_message || DEFAULT_CONFIG.paywall_message,
          paywall_url: remote.paywall_url || DEFAULT_CONFIG.paywall_url,
          features: {
            ai_copilot: remote.ai_copilot ?? true,
            multi_till_sync: remote.multi_till_sync ?? true,
            cloud_backup: remote.cloud_backup ?? true,
            unlimited_products: remote.unlimited_products ?? true,
            unlimited_sales: remote.unlimited_sales ?? true,
          },
          last_checked_at: new Date().toISOString(),
        };

        inMemoryConfig = newConfig;
        await setJsonMeta(CONFIG_META_KEY, newConfig);
      }
    }

    const lastHeartbeat = await getMeta(LAST_HEARTBEAT_KEY);
    const now = Date.now();
    if (!lastHeartbeat || now - Number(lastHeartbeat) > 6 * 3600 * 1000) {
      await registerDeviceInstallation(storeInfo);
      await setMeta(LAST_HEARTBEAT_KEY, String(now));
    }
  } catch {
    // Fallback gracefully to current cached config
  }

  return getAppControlConfig();
}

/**
 * Register installation / device in Supabase installations table (optional).
 */
async function registerDeviceInstallation(storeInfo?: { id?: number; name?: string; email?: string }) {
  try {
    const { getDeviceMetadata } = await import('./identity');
    const meta = getDeviceMetadata();

    let syncSuccessCount = 0;
    let syncFailCount = 0;
    let errorCount = 0;
    let lastSyncAt: string | null = null;

    try {
      const { db, getMeta } = await import('../db/dexie');
      const since24h = new Date(Date.now() - 86400_000).toISOString();

      const syncEvents = await db.telemetryEvents
        .filter((e) => (e.event === 'sync_completed' || e.event === 'sync_failed') && e.created_at > since24h)
        .toArray();

      syncSuccessCount = syncEvents.filter((e) => e.event === 'sync_completed').length;
      syncFailCount = syncEvents.filter((e) => e.event === 'sync_failed').length;

      errorCount = await db.errorEvents
        .filter((e) => e.created_at > since24h)
        .count();

      const metaVal = await getMeta('last_synced_at');
      lastSyncAt = metaVal || null;
    } catch {}

    const totalSyncs = syncSuccessCount + syncFailCount;
    const syncRate = totalSyncs > 0 ? syncSuccessCount / totalSyncs : 1.0;
    const errorPenalty = Math.min(errorCount / 10, 1.0);
    const syncScore = Math.round(syncRate * 40);
    const errorScore = Math.round((1 - errorPenalty) * 30);
    const versionScore = 20;
    const recencyScore = 10;
    const healthScore = syncScore + errorScore + versionScore + recencyScore;

    const networkState = navigator.onLine ? 'online' : 'offline';

    const payload = {
      install_id: meta.install_id,
      device_id: meta.device_id,
      session_id: meta.session_id,
      store_id: storeInfo?.id || null,
      store_name: storeInfo?.name || 'Unconfigured',
      store_email: storeInfo?.email || null,
      app_version: meta.app_version,
      commit_hash: meta.commit_hash,
      platform: meta.platform,
      language: meta.language,
      timezone: meta.timezone,
      screen_width: meta.screen_width,
      screen_height: meta.screen_height,
      first_installed_at: meta.first_installed_at,
      last_active_at: new Date().toISOString(),
      last_sync_at: lastSyncAt,
      sync_success_count_24h: syncSuccessCount,
      sync_fail_count_24h: syncFailCount,
      error_count_24h: errorCount,
      health_score: healthScore,
      network_state: networkState,
    };

    await fetchCloud(`${SUPABASE_URL}/rest/v1/installations`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    // Non-blocking
  }
}
