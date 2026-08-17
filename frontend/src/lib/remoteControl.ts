import { getJsonMeta, setJsonMeta, getMeta, setMeta } from '../db/dexie';
import { getInstallId, getDeviceMetadata } from './telemetry';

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

const SUPABASE_URL = 'https://fzoiiusuqvjhwivstbyb.supabase.co';
const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ6b2lpdXN1cXZqaHdpdnN0YnliIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQyNDgxNjUsImV4cCI6MjA5OTgyNDE2NX0.CH6Z7CxPaRxND2fivpcGu42RFmo8uxyBeeoeTuGEPCI';

const CONFIG_META_KEY = 'app_control_config';
const LAST_HEARTBEAT_KEY = 'last_supabase_heartbeat';

const DEFAULT_CONFIG: AppControlConfig = {
  mode: 'free',
  allow_offline_days: 30,
  paywall_title: 'Upgrade to Magida Pro',
  paywall_message: 'Keep selling seamlessly with unlimited cloud sync and advanced intelligence.',
  paywall_url: 'https://magida-pos.netlify.app',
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
    // Check if offline days exceeded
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
 * Sync remote control configuration and heartbeat installation to Supabase.
 */
export async function syncRemoteControl(storeInfo?: { id?: number; name?: string; email?: string }): Promise<AppControlConfig> {
  if (!navigator.onLine) {
    return getAppControlConfig();
  }

  try {
    // 1. Fetch remote config from Supabase
    const res = await fetch(`${SUPABASE_URL}/rest/v1/app_control?select=*&limit=1`, {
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

    // 2. Heartbeat / Register installation to Supabase
    const lastHeartbeat = await getMeta(LAST_HEARTBEAT_KEY);
    const now = Date.now();
    // Heartbeat once every 6 hours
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
 * Register installation / device in Supabase installations table.
 */
async function registerDeviceInstallation(storeInfo?: { id?: number; name?: string; email?: string }) {
  try {
    const meta = getDeviceMetadata();
    const payload = {
      install_id: getInstallId(),
      store_name: storeInfo?.name || 'Unconfigured',
      store_email: storeInfo?.email || null,
      app_version: meta.app_version,
      platform: meta.platform,
      user_agent: meta.user_agent,
      language: meta.language,
      last_active_at: new Date().toISOString(),
    };

    await fetch(`${SUPABASE_URL}/rest/v1/installations`, {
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
