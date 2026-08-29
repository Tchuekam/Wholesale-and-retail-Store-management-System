/**
 * MAGIDA — Performance Telemetry
 *
 * Tracks real-world performance of critical operations.
 *
 * Volume controls:
 *   - API calls only logged if >200ms (filters ~80% of fast calls)
 *   - Screen loads only logged if >100ms
 *   - Sync duration always logged (low frequency, high value)
 *   - Startup time logged once per session
 *
 * Thresholds (configurable via remote config):
 *   API:    <500ms GOOD | 500-2000ms WARN | >2000ms SLOW | >10000ms CRITICAL
 *   Screen: <300ms GOOD | 300-1000ms WARN | >1000ms SLOW
 *   Sync:   <5000ms GOOD | 5-30000ms WARN | >30000ms SLOW
 */

import { trackPerf } from '../telemetry';
import { MagidaEvent } from './events';

// These defaults can be overridden by remote config
let _thresholds = {
  api_min_log_ms: 200,      // Don't log API calls faster than this
  api_warn_ms: 500,
  api_slow_ms: 2000,
  api_critical_ms: 10000,
  screen_min_log_ms: 100,
  screen_warn_ms: 300,
  screen_slow_ms: 1000,
  sync_warn_ms: 5000,
  sync_slow_ms: 30000,
};

export function updatePerfThresholds(overrides: Partial<typeof _thresholds>) {
  _thresholds = { ..._thresholds, ...overrides };
}

function tier(
  durationMs: number,
  warn: number,
  slow: number,
  critical = Infinity
): 'good' | 'warn' | 'slow' | 'critical' {
  if (durationMs > critical) return 'critical';
  if (durationMs > slow) return 'slow';
  if (durationMs > warn) return 'warn';
  return 'good';
}

// ─── App startup ──────────────────────────────────────────────────────────────

let _startupTracked = false;

/**
 * Call this as early as possible in main.tsx / App.tsx.
 * Uses the Navigation Timing API for accuracy.
 */
export function trackStartupTime(): void {
  if (_startupTracked) return;
  _startupTracked = true;

  try {
    const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (entry) {
      const durationMs = Math.round(entry.domInteractive - entry.fetchStart);
      trackPerf(MagidaEvent.PERF_STARTUP, durationMs, {
        dom_interactive_ms: Math.round(entry.domInteractive),
        dom_complete_ms: Math.round(entry.domComplete),
        ttfb_ms: Math.round(entry.responseStart - entry.fetchStart),
      }).catch(() => {});
    } else {
      // Fallback: measure from script load (less accurate)
      const durationMs = Math.round(performance.now());
      trackPerf(MagidaEvent.PERF_STARTUP, durationMs, {
        method: 'performance.now_fallback',
      }).catch(() => {});
    }
  } catch {
    // Perf tracking must never crash
  }
}

// ─── API call timing ─────────────────────────────────────────────────────────

/**
 * Call around API requests. Only logs if duration exceeds min_log_ms threshold.
 */
export async function trackApiCall(
  path: string,
  method: string,
  durationMs: number,
  status: number,
  options: { offline?: boolean } = {}
): Promise<void> {
  if (durationMs < _thresholds.api_min_log_ms && !options.offline) return;

  await trackPerf(MagidaEvent.PERF_API_CALL, durationMs, {
    path: sanitizePath(path),
    method,
    status,
    offline: options.offline ?? false,
    tier: tier(durationMs, _thresholds.api_warn_ms, _thresholds.api_slow_ms, _thresholds.api_critical_ms),
  });
}

// Strip dynamic segments from paths to prevent cardinality explosion
function sanitizePath(path: string): string {
  return path
    .replace(/\/\d+/g, '/:id')
    .replace(/\/[0-9a-f-]{36}/gi, '/:uuid')
    .slice(0, 100);
}

// ─── Screen load timing ───────────────────────────────────────────────────────

/**
 * Use inside screen components:
 *   const t = startScreenTimer();
 *   // ... after data loaded ...
 *   endScreenTimer(t, 'dashboard');
 */
export function startScreenTimer(): number {
  return performance.now();
}

export async function endScreenTimer(startTime: number, screen: string): Promise<void> {
  const durationMs = Math.round(performance.now() - startTime);
  if (durationMs < _thresholds.screen_min_log_ms) return;

  await trackPerf(MagidaEvent.PERF_SCREEN_LOAD, durationMs, {
    screen,
    tier: tier(durationMs, _thresholds.screen_warn_ms, _thresholds.screen_slow_ms),
  });
}

// ─── Sync duration ────────────────────────────────────────────────────────────

export async function trackSyncDuration(
  durationMs: number,
  result: {
    sales_pushed: number;
    outbox_pushed: number;
    ok: boolean;
    error?: string;
  }
): Promise<void> {
  await trackPerf(MagidaEvent.PERF_SYNC_DURATION, durationMs, {
    sales_pushed: result.sales_pushed,
    outbox_pushed: result.outbox_pushed,
    ok: result.ok,
    error_hint: result.error ? result.error.slice(0, 100) : undefined,
    tier: tier(durationMs, _thresholds.sync_warn_ms, _thresholds.sync_slow_ms),
  });
}
