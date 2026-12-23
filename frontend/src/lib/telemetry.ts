/**
 * MAGIDA — Unified Telemetry Engine
 *
 * This is the transport layer. It knows HOW to send events to PostHog,
 * how to queue them offline, and how to flush the queue.
 *
 * It does NOT define event names (see analytics/events.ts).
 * It does NOT define identity (see identity.ts).
 *
 * Architecture:
 *   track(event, props)
 *       │
 *       ├── online  → POST to PostHog /capture/
 *       │              ↓ fails → queue locally in Dexie
 *       │
 *       └── offline → queue locally in Dexie
 *                      ↓ on reconnect or every 5min
 *                         → flush batch to PostHog /batch/
 *
 * Privacy rules enforced here:
 *   - Never log passwords, tokens, keys, raw PII
 *   - Sanitize props through sanitizeProps() before sending
 *   - Error stack traces: trimmed to 2000 chars only, fingerprinted
 */

import { db, getMeta, setMeta } from '../db/dexie';
import { getIdentityContext, getInstallId, getFirstSeenAt } from './identity';
import type { MagidaEventName } from './analytics/events';
import { MagidaEvent } from './analytics/events';
import { CLOUD_TELEMETRY_DISABLED, POSTHOG_API_KEY, POSTHOG_HOST, fetchCloud } from './cloudConfig';
import { getApiBase } from './serverUrl';

const TELEMETRY_INSTALL_TRACKED_KEY = 'telemetry_install_tracked';
const MAX_QUEUE_SIZE = 500; // configurable via remote config later
const EVENT_TTL_DAYS = 7;
const FLUSH_BATCH_SIZE = 30;
const FLUSH_INTERVAL_MS = 5 * 60 * 1000;

// ─── Error deduplication ──────────────────────────────────────────────────────
// Prevents 50,000 identical errors from flooding PostHog.
const _sessionErrorFingerprints = new Set<string>();
const MAX_UNIQUE_ERRORS_PER_SESSION = 20;

// ─── Prop sanitizer ───────────────────────────────────────────────────────────

const BLOCKED_PROP_KEYS = new Set([
  'password', 'token', 'api_key', 'secret', 'key', 'credential',
  'pin', 'pin_hash', 'password_hash', 'auth_token', 'device_token',
  'credit_card', 'card_number', 'cvv', 'ssn',
]);

function sanitizeProps(props: Record<string, any>): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(props)) {
    const lower = k.toLowerCase();
    if (BLOCKED_PROP_KEYS.has(lower) || lower.includes('password') || lower.includes('secret')) {
      continue; // Drop silently
    }
    // Trim overly long strings
    if (typeof v === 'string' && v.length > 2000) {
      clean[k] = v.slice(0, 2000) + '…';
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

// ─── Core track function ─────────────────────────────────────────────────────

/**
 * Track a product analytics event.
 *
 * Identity context (install_id, session_id, user_id, store_id, app_version,
 * platform) is automatically merged into every event — callers never need to
 * pass these manually.
 *
 * Returns void — telemetry must never throw or block the caller.
 */
export async function track(
  eventName: MagidaEventName,
  customProps: Record<string, any> = {}
): Promise<void> {
  if (CLOUD_TELEMETRY_DISABLED) return;
  try {
    const identity = getIdentityContext();
    const props = sanitizeProps({
      ...identity,
      ...customProps,
    });

    if (!navigator.onLine) {
      await queueEvent(eventName, props);
      return;
    }

    try {
      const res = await fetchCloud(`${POSTHOG_HOST}/capture/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: POSTHOG_API_KEY,
          event: eventName,
          distinct_id: identity.install_id,
          properties: props,
          timestamp: identity.timestamp,
        }),
      });

      if (!res.ok) {
        await queueEvent(eventName, props);
      }
    } catch {
      await queueEvent(eventName, props);
    }
  } catch {
    // Telemetry must never crash the app
  }
}

// Legacy alias — keeps existing call sites working
export const trackEvent = track;

// ─── Error tracking with dedup ────────────────────────────────────────────────

export interface ErrorPayload {
  error_type: string;
  message: string;
  stack?: string;
  screen?: string;
  action?: string;
  [key: string]: any;
}

export async function trackError(
  eventName: MagidaEventName,
  payload: ErrorPayload
): Promise<void> {
  try {
    // Deduplicate: same error_type + message only fires once per session
    const fingerprint = `${payload.error_type}:${payload.message?.slice(0, 100)}`;
    if (_sessionErrorFingerprints.has(fingerprint)) return;
    if (_sessionErrorFingerprints.size >= MAX_UNIQUE_ERRORS_PER_SESSION) return;
    _sessionErrorFingerprints.add(fingerprint);

    // Trim stack trace — never send full stacks to PostHog
    const sanitized = { ...payload };
    if (sanitized.stack) {
      sanitized.stack = sanitized.stack.slice(0, 2000);
      sanitized.stack_fingerprint = fingerprint;
      // Don't send the full stack to PostHog — just metadata
      delete sanitized.stack;
    }
    sanitized.error_fingerprint = fingerprint;

    await track(eventName, sanitized);

    // Mirror sanitized error metadata natively to the Magida Hub backend
    const errorId = `err_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const identity = getIdentityContext();
    fetchCloud(`${getApiBase()}/telemetry/errors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        error_id: errorId,
        install_id: identity.install_id,
        device_id: identity.device_id,
        session_id: identity.session_id,
        store_id: identity.store_id,
        app_version: identity.app_version,
        platform: identity.platform,
        screen: payload.screen ?? null,
        error_type: payload.error_type,
        message: payload.message || '',
        fingerprint,
      }),
    }).catch(() => { });

    // Mirror to local Dexie for fleet-level error analysis
    try {
      await db.errorEvents.put({
        id: errorId,
        session_id: identity.session_id,
        install_id: getInstallId(),
        error_type: payload.error_type,
        message: payload.message || '',
        stack: payload.stack?.slice(0, 5000) ?? null,
        fingerprint,
        screen: payload.screen ?? null,
        created_at: new Date().toISOString(),
        synced: false,
      });
    } catch {
      // Non-blocking
    }
  } catch {
    // Never throw
  }
}

// ─── Performance tracking ────────────────────────────────────────────────────

const PERF_API_WARN_MS = 500;
const PERF_API_SLOW_MS = 2000;

export async function trackPerf(
  eventName: MagidaEventName,
  durationMs: number,
  metadata: Record<string, any> = {}
): Promise<void> {
  // Only log if above minimum threshold to reduce volume
  if (eventName === MagidaEvent.PERF_API_CALL && durationMs < PERF_API_WARN_MS) return;

  let tier: 'good' | 'warn' | 'slow' | 'critical' = 'good';
  if (durationMs > 10000) tier = 'critical';
  else if (durationMs > PERF_API_SLOW_MS) tier = 'slow';
  else if (durationMs > PERF_API_WARN_MS) tier = 'warn';

  await track(eventName, {
    duration_ms: durationMs,
    tier,
    ...metadata,
  });
}

// ─── Offline queue ────────────────────────────────────────────────────────────

function generateEventId(): string {
  return `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function queueEvent(event: string, properties: Record<string, any>): Promise<void> {
  try {
    // Enforce max queue size
    const count = await db.telemetryEvents.count();
    if (count >= MAX_QUEUE_SIZE) {
      // Drop the oldest 10% to make room
      const oldest = await db.telemetryEvents
        .orderBy('created_at')
        .limit(Math.ceil(MAX_QUEUE_SIZE * 0.1))
        .primaryKeys();
      await db.telemetryEvents.bulkDelete(oldest as string[]);
    }

    const created_at = new Date().toISOString();
    await db.telemetryEvents.put({
      id: generateEventId(),
      event,
      properties,
      created_at,
      status: 'pending',
      attempts: 0,
    });
  } catch {
    // Non-blocking
  }
}

// ─── Flush offline queue ─────────────────────────────────────────────────────

export async function flushTelemetryQueue(): Promise<number> {
  if (CLOUD_TELEMETRY_DISABLED || !navigator.onLine) return 0;

  try {
    // Drop events older than TTL
    const ttlCutoff = new Date(Date.now() - EVENT_TTL_DAYS * 86400_000).toISOString();
    await db.telemetryEvents
      .where('created_at')
      .below(ttlCutoff)
      .delete();

    const pending = await db.telemetryEvents
      .where({ status: 'pending' })
      .limit(FLUSH_BATCH_SIZE)
      .toArray();

    if (pending.length === 0) return 0;

    const batch = pending.map((item) => ({
      event: item.event,
      distinct_id: item.properties?.install_id || getInstallId(),
      properties: {
        ...item.properties,
        flushed_from_offline_queue: true,
        original_created_at: item.created_at,
      },
      timestamp: item.created_at,
    }));

    const res = await fetchCloud(`${POSTHOG_HOST}/batch/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_API_KEY,
        batch,
      }),
    });

    if (res.ok) {
      const ids = pending.map((p) => p.id);
      await db.telemetryEvents.bulkDelete(ids);

      // Track the flush itself (low volume meta-event)
      await track(MagidaEvent.TELEMETRY_FLUSHED, {
        flushed_count: pending.length,
      });

      return pending.length;
    }
  } catch {
    // Non-blocking
  }

  return 0;
}

// ─── Initialization ───────────────────────────────────────────────────────────

let _telemetryInitialized = false;

export async function initTelemetry(): Promise<void> {
  if (_telemetryInitialized) return;
  _telemetryInitialized = true;
  try {
    const installId = getInstallId();
    const alreadyTracked = await getMeta(TELEMETRY_INSTALL_TRACKED_KEY);

    if (!alreadyTracked) {
      // First ever open on this installation
      await track(MagidaEvent.APP_INSTALLED, {
        first_installed_at: getFirstSeenAt(),
      });
      await setMeta(TELEMETRY_INSTALL_TRACKED_KEY, 'true');
    } else {
      // Check if version changed since last tracked
      const lastTrackedVersion = await getMeta('telemetry_last_version');
      const currentVersion = getIdentityContext().app_version;
      if (lastTrackedVersion && lastTrackedVersion !== currentVersion) {
        await track(MagidaEvent.APP_UPDATED, {
          old_version: lastTrackedVersion,
          new_version: currentVersion,
        });
      }
      await setMeta('telemetry_last_version', currentVersion);
    }

    // Flush any pending offline events
    window.addEventListener('online', () => {
      flushTelemetryQueue().catch(() => { });
    });

    // Background flush every 5 minutes
    setInterval(() => {
      flushTelemetryQueue().catch(() => { });
    }, FLUSH_INTERVAL_MS);

    // Track visibility changes
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        track(MagidaEvent.APP_BACKGROUNDED, {}).catch(() => { });
      } else if (document.visibilityState === 'visible') {
        track(MagidaEvent.APP_FOREGROUNDED, {}).catch(() => { });
      }
    });
  } catch {
    // Init must never fail the app
  }
}

// ─── Legacy re-exports ────────────────────────────────────────────────────────
// Keep these so existing call sites that import from 'telemetry' still compile.

export function getDeviceMetadata() {
  return getIdentityContext();
}

export { getInstallId } from './identity';
