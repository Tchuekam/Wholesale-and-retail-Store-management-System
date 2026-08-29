/**
 * MAGIDA — Advanced Feature Flags & A/B Testing
 *
 * Upgrades the basic remoteControl.ts feature flags with:
 *   - Scoped flags: global → platform → version_range → store_id → install_id
 *   - Rollout %: deterministic hash-based assignment
 *   - Kill switches: immediate disable regardless of other conditions
 *   - A/B experiment variant assignment
 *   - Exposure tracking (EXPERIMENT_EXPOSED event)
 *
 * ALWAYS SAFE FALLBACK: if Supabase is unreachable, uses last-cached config.
 * A missing config NEVER disables a feature in production.
 */

import { getInstallId, getIdentityContext, APP_VERSION } from '../identity';
import { track } from '../telemetry';
import { MagidaEvent } from './events';

export interface FeatureFlag {
  flag_key: string;
  enabled: boolean;
  rollout_percent: number;
  scope: 'global' | 'platform' | 'store' | 'install';
  target_ids: string[];
  min_version?: string | null;
  max_version?: string | null;
  platform?: string | null;
  kill_switch: boolean;
  experiment_id?: string | null;
  variant?: 'control' | 'treatment' | null;
  updated_at: string;
}

const CACHE_KEY = 'magida_feature_flags_v2';
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

// In-memory cache (primary)
let _flagsCache: Map<string, FeatureFlag> | null = null;
let _lastFetchAt = 0;

// Safe defaults — these never disable anything unless explicitly set
const SAFE_DEFAULTS: Record<string, boolean> = {
  ai_copilot: true,
  loyalty_system: true,
  broadcast_ads: true,
  inventory_tracking: true,
  customer_database: true,
  expense_tracking: true,
  purchasing_orders: true,
  advanced_reports: true,
  qr_pairing: true,
};

// ─── Version comparison ───────────────────────────────────────────────────────

function parseVersion(v: string): number[] {
  return String(v || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
}

function versionInRange(current: string, min?: string | null, max?: string | null): boolean {
  if (!min && !max) return true;
  const cur = parseVersion(current);
  if (min) {
    const minParts = parseVersion(min);
    for (let i = 0; i < 3; i++) {
      if ((cur[i] ?? 0) < (minParts[i] ?? 0)) return false;
      if ((cur[i] ?? 0) > (minParts[i] ?? 0)) break;
    }
  }
  if (max) {
    const maxParts = parseVersion(max);
    for (let i = 0; i < 3; i++) {
      if ((cur[i] ?? 0) > (maxParts[i] ?? 0)) return false;
      if ((cur[i] ?? 0) < (maxParts[i] ?? 0)) break;
    }
  }
  return true;
}

// ─── Deterministic hash-based rollout ─────────────────────────────────────────

async function hashToPercent(input: string): Promise<number> {
  try {
    const encoded = new TextEncoder().encode(input);
    const hashBuf = await crypto.subtle.digest('SHA-256', encoded);
    const view = new DataView(hashBuf);
    return view.getUint32(0, false) % 100;
  } catch {
    // Fallback: simple string hash
    let h = 0;
    for (let i = 0; i < input.length; i++) {
      h = ((h << 5) - h + input.charCodeAt(i)) | 0;
    }
    return Math.abs(h) % 100;
  }
}

// ─── Flag evaluation ──────────────────────────────────────────────────────────

async function evaluateFlag(
  flag: FeatureFlag,
  ctx: ReturnType<typeof getIdentityContext>
): Promise<boolean> {
  // Kill switch beats everything
  if (flag.kill_switch) return false;

  // Globally disabled
  if (!flag.enabled) return false;

  // Version gating
  if (!versionInRange(ctx.app_version, flag.min_version, flag.max_version)) return false;

  // Platform targeting
  if (flag.platform && flag.platform !== ctx.platform) return false;

  // Explicit target list (overrides rollout %)
  if (flag.target_ids?.length > 0) {
    if (
      flag.target_ids.includes(ctx.install_id) ||
      (ctx.store_id && flag.target_ids.includes(String(ctx.store_id)))
    ) {
      return true;
    }
    // If in target list mode and not in list, deny (scoped exclusion)
    if (flag.scope === 'install' || flag.scope === 'store') return false;
  }

  // Rollout % gating
  if (flag.rollout_percent < 100) {
    const hashInput = `${ctx.install_id}:${flag.flag_key}`;
    const bucket = await hashToPercent(hashInput);
    if (bucket >= flag.rollout_percent) return false;
  }

  return true;
}

// ─── Public API ───────────────────────────────────────────────────────────────

export async function isFeatureEnabled(key: string): Promise<boolean> {
  try {
    const flags = await getFlags();
    const flag = flags.get(key);

    if (!flag) {
      // Not configured → fall back to safe default (never blocks a feature)
      return SAFE_DEFAULTS[key] ?? true;
    }

    const ctx = getIdentityContext();
    const result = await evaluateFlag(flag, ctx);

    if (!result && flag.kill_switch) {
      await track(MagidaEvent.FEATURE_BLOCKED, {
        flag_key: key,
        reason: 'kill_switch',
      }).catch(() => {});
    }

    return result;
  } catch {
    return SAFE_DEFAULTS[key] ?? true;
  }
}

// Synchronous version — uses cached value, falls back to safe default
export function isFeatureEnabledSync(key: string): boolean {
  if (!_flagsCache) return SAFE_DEFAULTS[key] ?? true;
  const flag = _flagsCache.get(key);
  if (!flag) return SAFE_DEFAULTS[key] ?? true;
  if (flag.kill_switch || !flag.enabled) return false;
  return true; // Sync can't do async hash, so skip rollout % check
}

// ─── A/B Experiments ─────────────────────────────────────────────────────────

export async function getVariant(experimentId: string): Promise<'control' | 'treatment'> {
  try {
    const flags = await getFlags();
    for (const flag of flags.values()) {
      if (flag.experiment_id === experimentId) {
        const ctx = getIdentityContext();
        const hashInput = `${ctx.install_id}:${experimentId}`;
        const bucket = await hashToPercent(hashInput);
        const variant: 'control' | 'treatment' = bucket < (flag.rollout_percent ?? 50)
          ? 'treatment'
          : 'control';
        return variant;
      }
    }
  } catch {}
  return 'control';
}

export async function trackExposure(experimentId: string, variant: string): Promise<void> {
  await track(MagidaEvent.EXPERIMENT_EXPOSED, {
    experiment_id: experimentId,
    variant,
  });
}

// ─── Cache management ─────────────────────────────────────────────────────────

async function getFlags(): Promise<Map<string, FeatureFlag>> {
  // Use in-memory cache if fresh
  if (_flagsCache && Date.now() - _lastFetchAt < CACHE_TTL_MS) {
    return _flagsCache;
  }

  // Try fetching from Supabase REST
  try {
    const res = await fetch('https://fzoiiusuqvjhwivstbyb.supabase.co/rest/v1/feature_flags?select=*', {
      method: 'GET',
      headers: {
        apikey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ6b2lpdXN1cXZqaHdpdnN0YnliIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NDUxOTA0OTgsImV4cCI6MjA2MDc2NjQ5OH0.Xg6qzJPFfgENTBfnMi1K9wJOTHvCKcP88KMq5rfH6sQ',
        Authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ6b2lpdXN1cXZqaHdpdnN0YnliIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NDUxOTA0OTgsImV4cCI6MjA2MDc2NjQ5OH0.Xg6qzJPFfgENTBfnMi1K9wJOTHvCKcP88KMq5rfH6sQ',
      },
    });

    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        const map = new Map<string, FeatureFlag>();
        for (const row of data) {
          map.set(row.flag_key, row as FeatureFlag);
        }
        _flagsCache = map;
        _lastFetchAt = Date.now();

        // Persist to localStorage for next cold start
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify({
            flags: Array.from(map.entries()),
            cached_at: new Date().toISOString(),
          }));
        } catch {}

        return map;
      }
    }
  } catch {}

  // Fallback to localStorage cache
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const { flags } = JSON.parse(raw);
      _flagsCache = new Map(flags);
      return _flagsCache;
    }
  } catch {}

  // Final fallback: empty map (safe defaults kick in per-flag)
  return _flagsCache ?? new Map();
}

export async function refreshFeatureFlags(): Promise<void> {
  _flagsCache = null;
  await getFlags();
}
