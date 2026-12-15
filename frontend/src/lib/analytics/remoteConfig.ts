/**
 * MAGIDA — Remote Configuration System
 *
 * Fetches runtime configuration from Supabase `remote_configs` table.
 * Every value has a hardcoded safe default that cannot be overridden to
 * a dangerous value — validation runs before any remote value is applied.
 *
 * If Supabase is unreachable:
 *   1. Use localStorage-cached config (last successful fetch)
 *   2. If no cache: use hardcoded safe defaults
 *
 * The app NEVER bricks from a bad remote config.
 */

import { track } from '../telemetry';
import { MagidaEvent } from './events';
import { CLOUD_TELEMETRY_DISABLED, SUPABASE_URL, SUPABASE_ANON_KEY, fetchCloud } from '../cloudConfig';
import { getApiBase } from '../serverUrl';
import { getIdentityContext } from '../identity';

export interface RemoteConfig {
  // Sync & connectivity
  sync_interval_ms: number;
  api_timeout_ms: number;
  max_offline_days: number;

  // Telemetry
  telemetry_flush_interval_ms: number;
  max_telemetry_queue_size: number;
  telemetry_event_ttl_days: number;

  // Heartbeat
  heartbeat_interval_ms: number;
  update_check_interval_ms: number;

  // Performance thresholds
  perf_api_min_log_ms: number;
  perf_api_warn_ms: number;
  perf_api_slow_ms: number;
  perf_screen_warn_ms: number;
  perf_sync_warn_ms: number;

  // Maintenance mode
  maintenance_mode: boolean;
  maintenance_message: string;
  maintenance_start: string | null;
  maintenance_end: string | null;
  maintenance_allowed_roles: string[];

  // OTA / Updates
  web_bundle_channel: 'production' | 'beta' | 'staging';
  force_update_min_version: string | null;

  // Feature kill-alls (simpler than per-flag system)
  disable_copilot: boolean;
  disable_loyalty: boolean;
}

const SAFE_DEFAULTS: RemoteConfig = {
  sync_interval_ms: 30_000,
  api_timeout_ms: 15_000,
  max_offline_days: 30,

  telemetry_flush_interval_ms: 300_000,
  max_telemetry_queue_size: 500,
  telemetry_event_ttl_days: 7,

  heartbeat_interval_ms: 21_600_000, // 6h
  update_check_interval_ms: 21_600_000,

  perf_api_min_log_ms: 200,
  perf_api_warn_ms: 500,
  perf_api_slow_ms: 2000,
  perf_screen_warn_ms: 300,
  perf_sync_warn_ms: 5000,

  maintenance_mode: false,
  maintenance_message: 'MAGIDA est en maintenance. Revenez dans quelques instants.',
  maintenance_start: null,
  maintenance_end: null,
  maintenance_allowed_roles: ['admin'],

  web_bundle_channel: 'production',
  force_update_min_version: null,

  disable_copilot: false,
  disable_loyalty: false,
};

const CACHE_KEY = 'magida_remote_config_v1';
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

let _config: RemoteConfig = { ...SAFE_DEFAULTS };
let _lastFetchAt = 0;

// ─── Validation ───────────────────────────────────────────────────────────────

function validate(raw: any): RemoteConfig {
  const merged: RemoteConfig = { ...SAFE_DEFAULTS };

  // Validate numerics (must be positive numbers within sane bounds)
  const numericBounds: Record<string, [number, number]> = {
    sync_interval_ms: [5_000, 300_000],
    api_timeout_ms: [3_000, 60_000],
    max_offline_days: [1, 365],
    telemetry_flush_interval_ms: [60_000, 3_600_000],
    max_telemetry_queue_size: [10, 5_000],
    telemetry_event_ttl_days: [1, 30],
    heartbeat_interval_ms: [600_000, 86_400_000],
    update_check_interval_ms: [600_000, 86_400_000],
    perf_api_min_log_ms: [0, 5_000],
    perf_api_warn_ms: [100, 30_000],
    perf_api_slow_ms: [500, 60_000],
    perf_screen_warn_ms: [50, 10_000],
    perf_sync_warn_ms: [1_000, 120_000],
  };

  for (const [key, [min, max]] of Object.entries(numericBounds)) {
    const v = Number(raw?.[key]);
    if (Number.isFinite(v) && v >= min && v <= max) {
      (merged as any)[key] = v;
    }
  }

  // Booleans
  const booleans = [
    'maintenance_mode', 'disable_copilot', 'disable_loyalty',
  ] as const;
  for (const key of booleans) {
    if (typeof raw?.[key] === 'boolean') merged[key] = raw[key];
  }

  // Strings
  if (typeof raw?.maintenance_message === 'string' && raw.maintenance_message.length < 500) {
    merged.maintenance_message = raw.maintenance_message;
  }
  if (typeof raw?.maintenance_start === 'string') merged.maintenance_start = raw.maintenance_start;
  if (typeof raw?.maintenance_end === 'string') merged.maintenance_end = raw.maintenance_end;
  if (typeof raw?.force_update_min_version === 'string') merged.force_update_min_version = raw.force_update_min_version;

  // Arrays
  if (Array.isArray(raw?.maintenance_allowed_roles)) {
    merged.maintenance_allowed_roles = raw.maintenance_allowed_roles.filter(
      (r: any) => typeof r === 'string'
    );
  }

  // Enum
  if (['production', 'beta', 'staging'].includes(raw?.web_bundle_channel)) {
    merged.web_bundle_channel = raw.web_bundle_channel;
  }

  return merged;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** Get the current (validated, cached) remote config. Always returns a value. */
export function getRemoteConfig(): RemoteConfig {
  return _config;
}

/** Validate and apply a remote config payload received from backend heartbeat or config endpoint. */
export function applyRemoteConfig(raw: any): RemoteConfig {
  if (!raw || typeof raw !== 'object') return _config;
  const validated = validate(raw);
  _config = validated;
  _lastFetchAt = Date.now();
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      config: validated,
      cached_at: new Date().toISOString(),
    }));
  } catch {}
  return validated;
}

/** Fetch fresh config from Magida Hub backend (or optional Supabase fallback). */
export async function syncRemoteConfig(force = false): Promise<void> {
  // Use cache if still fresh
  if (!force && Date.now() - _lastFetchAt < CACHE_TTL_MS) return;

  try {
    const ctx = getIdentityContext();
    const params = new URLSearchParams({ platform: ctx.platform });
    if (ctx.store_id) params.set('store_id', ctx.store_id);
    if (ctx.install_id) params.set('install_id', ctx.install_id);

    const res = await fetchCloud(`${getApiBase()}/telemetry/config?${params.toString()}`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.remote_config && typeof data.remote_config === 'object') {
        const validated = applyRemoteConfig(data.remote_config);
        if (validated.maintenance_mode) {
          await track(MagidaEvent.MAINTENANCE_SHOWN, {
            message: validated.maintenance_message,
            end: validated.maintenance_end,
          }).catch(() => {});
        }
        return;
      }
    }
  } catch {}

  if (!CLOUD_TELEMETRY_DISABLED && (typeof navigator === 'undefined' || navigator.onLine)) {
    try {
      const res = await fetchCloud(`${SUPABASE_URL}/rest/v1/remote_configs?select=config_key,config_value`, {
        method: 'GET',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        },
      });

    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        // Merge all rows into a flat config object
        const raw: Record<string, any> = {};
        for (const row of data) {
          raw[row.config_key] = row.config_value;
        }

        const validated = applyRemoteConfig(raw);

        // Fire maintenance mode event if active
        if (validated.maintenance_mode) {
          await track(MagidaEvent.MAINTENANCE_SHOWN, {
            message: validated.maintenance_message,
            end: validated.maintenance_end,
          }).catch(() => {});
        }

        return;
      }
    }
    } catch {}
  }

  // Fallback: try localStorage cache
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const { config } = JSON.parse(raw);
      _config = validate(config);
    }
  } catch {}
  // If all fails, _config stays as SAFE_DEFAULTS — app always works
}

/** Initialize: load from localStorage cache immediately (synchronous), then fetch fresh. */
export function initRemoteConfig(): void {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const { config } = JSON.parse(raw);
      _config = validate(config);
    }
  } catch {}

  // Fetch fresh in background
  syncRemoteConfig().catch(() => {});
}
