/**
 * MAGIDA — Session Lifecycle Tracker
 *
 * Manages the full arc of a user session:
 *   open → heartbeat → close (or crash-recover)
 *
 * Design principles:
 *   1. Session duration is measured from last_activity_at, NOT started_at.
 *      If the OS kills the app at minute 3 of a 60-minute session, the
 *      recovered session reports ~3 minutes, not 60.
 *   2. session_id is generated fresh on each open. It flows into every
 *      analytics event via identity.ts → getIdentityContext().
 *   3. On next open after a crash, the previous open session is closed
 *      with recovered=true and duration derived from last_activity_at.
 *   4. Sessions older than 30 days are pruned automatically.
 */

import { db } from '../db/dexie';
import type { SessionRecord } from '../db/dexie';
import { getIdentityContext, getInstallId, getSessionId, refreshSessionId } from './identity';
import { track } from './telemetry';
import { MagidaEvent } from './analytics/events';

const SESSION_HEARTBEAT_MS = 30_000; // update last_activity_at every 30s
const SESSION_MAX_AGE_DAYS = 30;

let _heartbeatHandle: ReturnType<typeof setInterval> | null = null;
let _currentSessionId: string | null = null;
let _sessionStarted = false;

// ─── Start a new session ─────────────────────────────────────────────────────

export async function startSession(): Promise<void> {
  if (_sessionStarted) return;
  _sessionStarted = true;
  try {
    // 1. Recover any unclosed previous session first
    await recoverOrphanedSessions();

    // 2. Create the new session record in Dexie
    const ctx = getIdentityContext();
    const sessionId = getSessionId();
    _currentSessionId = sessionId;

    const record: SessionRecord = {
      id: sessionId,
      install_id: getInstallId(),
      device_id: ctx.device_id,
      user_id: ctx.user_id,
      store_id: ctx.store_id,
      app_version: ctx.app_version,
      platform: ctx.platform,
      started_at: ctx.timestamp,
      last_activity_at: ctx.timestamp,
      ended_at: null,
      duration_ms: null,
      screen_count: 0,
      recovered: false,
    };

    await db.sessions.put(record);

    // 3. Fire SESSION_STARTED event
    await track(MagidaEvent.SESSION_STARTED, {
      referrer: document.referrer || 'direct',
    });

    // 4. Start heartbeat
    startHeartbeat();

    // 5. Register cleanup handlers
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('beforeunload', handleBeforeUnload);

    // 6. Prune old sessions
    pruneOldSessions().catch(() => {});
  } catch {
    // Session tracking must never crash the app
  }
}

// ─── Update context (called when user logs in) ────────────────────────────────

export async function updateSessionContext(ctx: {
  userId?: string | null;
  storeId?: string | null;
  deviceId?: string | null;
}): Promise<void> {
  if (!_currentSessionId) return;
  try {
    const updates: Partial<SessionRecord> = {};
    if (ctx.userId !== undefined) updates.user_id = ctx.userId;
    if (ctx.storeId !== undefined) updates.store_id = ctx.storeId;
    if (ctx.deviceId !== undefined) updates.device_id = ctx.deviceId;
    await db.sessions.update(_currentSessionId, updates);
  } catch {}
}

export async function incrementScreenCount(): Promise<void> {
  if (!_currentSessionId) return;
  try {
    const session = await db.sessions.get(_currentSessionId);
    if (session) {
      await db.sessions.update(_currentSessionId, {
        screen_count: (session.screen_count ?? 0) + 1,
        last_activity_at: new Date().toISOString(),
      });
    }
  } catch {}
}

// ─── End session cleanly ─────────────────────────────────────────────────────

export async function endSession(reason: 'user' | 'pagehide' | 'visibility' = 'pagehide'): Promise<void> {
  if (!_currentSessionId) return;
  try {
    stopHeartbeat();
    const session = await db.sessions.get(_currentSessionId);
    if (!session || session.ended_at) return;

    const now = new Date().toISOString();
    const startMs = new Date(session.started_at).getTime();
    const durationMs = Number.isFinite(startMs) ? Math.max(0, new Date(now).getTime() - startMs) : 0;

    await db.sessions.update(_currentSessionId, {
      ended_at: now,
      duration_ms: durationMs,
      last_activity_at: now,
    });

    await track(MagidaEvent.SESSION_ENDED, {
      duration_ms: durationMs,
      screen_count: session.screen_count,
      reason,
    });

    _currentSessionId = null;
  } catch {}
}

// ─── Recover orphaned sessions from previous crashes ─────────────────────────

async function recoverOrphanedSessions(): Promise<void> {
  try {
    const openSessions = await db.sessions
      .filter((s) => s.ended_at === null)
      .toArray();

    for (const session of openSessions) {
      const lastActivity = new Date(session.last_activity_at).getTime();
      const idleMs = Date.now() - lastActivity;

      // Only recover sessions where last activity was more than 2 minutes ago
      // (to avoid recovering a session on the same tab after a quick reload)
      if (idleMs < 2 * 60 * 1000) continue;

      const startMs = new Date(session.started_at).getTime();
      const activeDurationMs = Number.isFinite(startMs) ? Math.max(0, lastActivity - startMs) : 0;
      const endedAt = new Date(lastActivity).toISOString();
      await db.sessions.update(session.id, {
        ended_at: endedAt,
        duration_ms: activeDurationMs,
        recovered: true,
      });

      // Fire a recovered session-end event for analytics
      await track(MagidaEvent.SESSION_ENDED, {
        duration_ms: activeDurationMs,
        screen_count: session.screen_count,
        reason: 'crash_recovery',
        recovered: true,
        original_session_id: session.id,
      });
    }
  } catch {}
}

// ─── Heartbeat ───────────────────────────────────────────────────────────────

function startHeartbeat() {
  if (_heartbeatHandle) return;
  _heartbeatHandle = setInterval(async () => {
    if (!_currentSessionId) return;
    try {
      await db.sessions.update(_currentSessionId, {
        last_activity_at: new Date().toISOString(),
      });
    } catch {}
  }, SESSION_HEARTBEAT_MS);
}

function stopHeartbeat() {
  if (_heartbeatHandle) {
    clearInterval(_heartbeatHandle);
    _heartbeatHandle = null;
  }
}

// ─── Browser event handlers ──────────────────────────────────────────────────

function handlePageHide() {
  // pagehide is the most reliable exit event (fires on mobile kill too)
  // Use sendBeacon for reliability — it fires even on page kill
  const session = _currentSessionId;
  if (!session) return;

  // Best-effort sync close. Async is unreliable here.
  endSession('pagehide').catch(() => {});
}

function handleVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    // Update last_activity_at synchronously
    if (_currentSessionId) {
      db.sessions
        .update(_currentSessionId, { last_activity_at: new Date().toISOString() })
        .catch(() => {});
    }
  }
}

function handleBeforeUnload() {
  if (_currentSessionId) {
    db.sessions
      .update(_currentSessionId, { last_activity_at: new Date().toISOString() })
      .catch(() => {});
  }
}

// ─── Prune old sessions ───────────────────────────────────────────────────────

async function pruneOldSessions(): Promise<void> {
  const cutoff = new Date(Date.now() - SESSION_MAX_AGE_DAYS * 86400_000).toISOString();
  try {
    await db.sessions.where('started_at').below(cutoff).delete();
  } catch {}
}

// ─── Query helpers ────────────────────────────────────────────────────────────

export async function getSessionStats(): Promise<{
  total_sessions: number;
  avg_duration_ms: number;
  total_screen_views: number;
}> {
  try {
    const sessions = await db.sessions
      .filter((s) => s.ended_at !== null && s.duration_ms !== null)
      .toArray();

    const total = sessions.length;
    const avgDuration = total > 0
      ? sessions.reduce((sum, s) => sum + (s.duration_ms ?? 0), 0) / total
      : 0;
    const screenViews = sessions.reduce((sum, s) => sum + (s.screen_count ?? 0), 0);

    return {
      total_sessions: total,
      avg_duration_ms: Math.round(avgDuration),
      total_screen_views: screenViews,
    };
  } catch {
    return { total_sessions: 0, avg_duration_ms: 0, total_screen_views: 0 };
  }
}
