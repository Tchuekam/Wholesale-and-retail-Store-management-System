/**
 * MAGIDA — Backend Telemetry & Remote Control Routes
 *
 * Routes:
 *   POST /api/telemetry/errors              — receive error reports from devices (rate-limited)
 *   POST /api/telemetry/heartbeat           — Web/Mobile/Till live heartbeat + control delivery
 *   GET  /api/telemetry/config              — fetch remote config, app control & active broadcasts
 *   POST /api/telemetry/broadcasts/:id/event — record broadcast impression or click
 *   GET  /api/telemetry/fleet               — admin: store device fleet overview
 *   GET  /api/telemetry/errors/summary      — admin: store error statistics
 */

const express = require('express');
const pool = require('../db');
const { requireAuth, requireAdmin, verifyAccessToken } = require('../middleware/auth');
const { telemetryRateLimiter, clientIp } = require('../middleware/rateLimit');
const { wrapRouter, parsePositiveInt } = require('../middleware/asyncHandler');

async function resolveOptionalAuth(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  const verified = await verifyAccessToken(token);
  return verified.ok ? verified.user : null;
}

const router = express.Router();

const DEFAULT_REMOTE_CONFIG = {
  maintenance_mode: false,
  maintenance_message: 'MAGIDA est en maintenance. Vos données locales sont en sécurité.',
  maintenance_start: null,
  maintenance_end: null,
  maintenance_allowed_roles: ['admin'],
  force_update_min_version: null,
  web_bundle_channel: 'production',
  disable_copilot: false,
  disable_loyalty: false,
  sync_interval_ms: 30000,
  api_timeout_ms: 15000,
  max_offline_days: 30,
  heartbeat_interval_ms: 60000,
  allow_new_registrations: true,
};

const DEFAULT_APP_CONTROL = {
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
    visual_counter: true,
    loyalty: true,
  },
};

function normalizePlatform(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'android_native' || val === 'mobile_web' || val === 'desktop_web') return val;
  if (val === 'android' || val === 'mobile') return 'android_native';
  return 'desktop_web';
}

function getPlatformBucket(platform) {
  return normalizePlatform(platform) === 'android_native' ? 'mobile' : 'web';
}

function getClientIp(req) {
  return clientIp(req);
}

async function loadPlatformControls({ storeId = null, platform = 'desktop_web' } = {}) {
  let remoteConfig = { ...DEFAULT_REMOTE_CONFIG };
  let appControl = { ...DEFAULT_APP_CONTROL, features: { ...DEFAULT_APP_CONTROL.features } };
  let broadcasts = [];

  try {
    const cfgRes = await pool.query(
      `SELECT key, value FROM platform_config WHERE key IN ('remote_config', 'app_control')`
    );
    for (const row of cfgRes.rows) {
      if (row.key === 'remote_config' && row.value && typeof row.value === 'object') {
        remoteConfig = { ...DEFAULT_REMOTE_CONFIG, ...row.value };
      } else if (row.key === 'app_control' && row.value && typeof row.value === 'object') {
        appControl = {
          ...DEFAULT_APP_CONTROL,
          ...row.value,
          features: { ...DEFAULT_APP_CONTROL.features, ...(row.value.features || {}) },
        };
      }
    }
  } catch (err) {
    if (err?.code !== '42P01') {
      console.error('[telemetry] Failed to load platform_config:', err.message);
    }
  }

  try {
    const bucket = getPlatformBucket(platform);
    const bcRes = await pool.query(
      `SELECT id, title, message, badge, type, target_platform, target_store_id,
              cta_label, cta_url, start_at, expires_at
       FROM platform_broadcasts
       WHERE is_active = true
         AND start_at <= now()
         AND expires_at >= now()
         AND (target_platform = 'all' OR target_platform = $1)
         AND (target_store_id IS NULL OR ($2::int IS NOT NULL AND target_store_id = $2::int))
       ORDER BY created_at DESC
       LIMIT 10`,
      [bucket, storeId]
    );
    broadcasts = bcRes.rows;
  } catch (err) {
    if (err?.code !== '42P01') {
      console.error('[telemetry] Failed to load platform_broadcasts:', err.message);
    }
  }

  return { remote_config: remoteConfig, app_control: appControl, broadcasts };
}

// POST /api/telemetry/errors — receive device error reports
router.post('/errors', telemetryRateLimiter, async (req, res) => {
  const {
    error_id,
    install_id,
    device_id,
    session_id,
    store_id,
    app_version,
    platform,
    screen,
    error_type,
    message,
    fingerprint,
  } = req.body;

  if (!error_id || !error_type || !message) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const authedUser = await resolveOptionalAuth(req);
  // Only associate error reports with a store_id when verified via Bearer token,
  // preventing unauthenticated callers from poisoning another store's error telemetry.
  const safe = {
    error_id: String(error_id).slice(0, 64),
    install_id: install_id ? String(install_id).slice(0, 64) : null,
    device_id: authedUser?.device_id || (device_id ? String(device_id).slice(0, 64) : null),
    session_id: session_id ? String(session_id).slice(0, 64) : null,
    store_id: authedUser?.store_id ? Number(authedUser.store_id) : null,
    app_version: app_version ? String(app_version).slice(0, 20) : null,
    platform: platform ? String(platform).slice(0, 30) : null,
    screen: screen ? String(screen).slice(0, 60) : null,
    error_type: String(error_type).slice(0, 60),
    message: String(message).slice(0, 500),
    fingerprint: fingerprint ? String(fingerprint).slice(0, 128) : null,
  };

  await pool.query(
    `INSERT INTO error_reports
       (error_id, install_id, device_id, session_id, store_id,
        app_version, platform, screen, error_type, error_message, fingerprint)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (error_id) DO NOTHING`,
    [
      safe.error_id,
      safe.install_id,
      safe.device_id,
      safe.session_id,
      safe.store_id,
      safe.app_version,
      safe.platform,
      safe.screen,
      safe.error_type,
      safe.message,
      safe.fingerprint,
    ]
  );

  res.json({ ok: true });
});

// POST /api/telemetry/heartbeat — Web, Mobile APK & Till heartbeat with live control delivery
router.post('/heartbeat', telemetryRateLimiter, async (req, res) => {
  const {
    install_id,
    device_id,
    session_id,
    store_id,
    user_id,
    user_name,
    user_role,
    platform,
    app_version,
    commit_hash,
    screen,
    language,
    timezone,
    screen_resolution,
    online,
    pending_sync_count,
    error_count_24h,
    health_score,
  } = req.body || {};

  if (!install_id) {
    return res.status(400).json({ error: 'install_id required' });
  }

  const authedUser = await resolveOptionalAuth(req);
  const cleanInstallId = String(install_id).trim().slice(0, 128);
  const verifiedStoreId = authedUser?.store_id ? Number(authedUser.store_id) : null;
  // Never trust caller-supplied store_id, user_id, user_name, or user_role on
  // unauthenticated heartbeats (prevents cross-tenant session spoofing/poisoning).
  const parsedStoreId = verifiedStoreId;
  const parsedUserId = authedUser?.id ? Number(authedUser.id) : null;
  const verifiedUserName = authedUser?.name ? String(authedUser.name).slice(0, 120) : null;
  const verifiedUserRole = authedUser?.role ? String(authedUser.role).slice(0, 40) : null;
  const cleanPlatform = normalizePlatform(platform);
  const cleanDeviceId = device_id ? String(device_id).trim().slice(0, 128) : null;
  const cleanAppVersion = app_version ? String(app_version).trim().slice(0, 30) : null;
  const clientIp = getClientIp(req);
  const userAgent = req.headers['user-agent'] ? String(req.headers['user-agent']).slice(0, 500) : null;

  const parsedPending = Number.isFinite(Number(pending_sync_count))
    ? Math.max(0, Math.min(100000, Math.round(Number(pending_sync_count))))
    : 0;
  const parsedErrors = Number.isFinite(Number(error_count_24h))
    ? Math.max(0, Math.min(100000, Math.round(Number(error_count_24h))))
    : 0;
  const parsedHealth = Number.isFinite(Number(health_score))
    ? Math.max(0, Math.min(100, Math.round(Number(health_score))))
    : 100;

  // Only update `devices` when authenticated for that store so anonymous callers
  // cannot spoof device last_seen_at / app_version / IP across stores.
  if (cleanDeviceId && verifiedStoreId) {
    await pool
      .query(
        `UPDATE devices
         SET last_seen_at = now(),
             app_version = COALESCE($1, app_version),
             install_id = COALESCE($2, install_id),
             ip_address = COALESCE($3, ip_address)
         WHERE device_id = $4 AND store_id = $5 AND status = 'active'`,
        [cleanAppVersion, cleanInstallId, clientIp ? String(clientIp).slice(0, 80) : null, cleanDeviceId, verifiedStoreId]
      )
      .catch(() => {});
  }

  let blocked = false;
  let blockedReason = null;
  let effectiveStoreId = parsedStoreId;

  try {
    const upsertRes = await pool.query(
      `INSERT INTO client_sessions (
         install_id, device_id, session_id, store_id, user_id, user_name, user_role,
         platform, app_version, commit_hash, current_screen, language, timezone,
         screen_resolution, user_agent, ip_address, online, pending_sync_count,
         error_count_24h, health_score, first_seen_at, last_seen_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,now(),now())
       ON CONFLICT (install_id) DO UPDATE SET
         device_id = CASE WHEN EXCLUDED.store_id IS NOT NULL THEN COALESCE(EXCLUDED.device_id, client_sessions.device_id) ELSE client_sessions.device_id END,
         session_id = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN COALESCE(EXCLUDED.session_id, client_sessions.session_id) ELSE client_sessions.session_id END,
         store_id = COALESCE(EXCLUDED.store_id, client_sessions.store_id),
         user_id = COALESCE(EXCLUDED.user_id, client_sessions.user_id),
         user_name = COALESCE(EXCLUDED.user_name, client_sessions.user_name),
         user_role = COALESCE(EXCLUDED.user_role, client_sessions.user_role),
         platform = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN EXCLUDED.platform ELSE client_sessions.platform END,
         app_version = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN COALESCE(EXCLUDED.app_version, client_sessions.app_version) ELSE client_sessions.app_version END,
         commit_hash = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN COALESCE(EXCLUDED.commit_hash, client_sessions.commit_hash) ELSE client_sessions.commit_hash END,
         current_screen = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN COALESCE(EXCLUDED.current_screen, client_sessions.current_screen) ELSE client_sessions.current_screen END,
         language = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN COALESCE(EXCLUDED.language, client_sessions.language) ELSE client_sessions.language END,
         timezone = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN COALESCE(EXCLUDED.timezone, client_sessions.timezone) ELSE client_sessions.timezone END,
         screen_resolution = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN COALESCE(EXCLUDED.screen_resolution, client_sessions.screen_resolution) ELSE client_sessions.screen_resolution END,
         user_agent = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN COALESCE(EXCLUDED.user_agent, client_sessions.user_agent) ELSE client_sessions.user_agent END,
         ip_address = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN COALESCE(EXCLUDED.ip_address, client_sessions.ip_address) ELSE client_sessions.ip_address END,
         online = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN EXCLUDED.online ELSE client_sessions.online END,
         pending_sync_count = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN EXCLUDED.pending_sync_count ELSE client_sessions.pending_sync_count END,
         error_count_24h = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN EXCLUDED.error_count_24h ELSE client_sessions.error_count_24h END,
         health_score = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN EXCLUDED.health_score ELSE client_sessions.health_score END,
         last_seen_at = CASE WHEN EXCLUDED.store_id IS NOT NULL OR client_sessions.store_id IS NULL THEN now() ELSE client_sessions.last_seen_at END
       RETURNING blocked, blocked_reason, store_id`,
      [
        cleanInstallId,
        cleanDeviceId,
        session_id ? String(session_id).slice(0, 128) : null,
        parsedStoreId,
        parsedUserId,
        verifiedUserName,
        verifiedUserRole,
        cleanPlatform,
        cleanAppVersion,
        commit_hash ? String(commit_hash).slice(0, 40) : null,
        screen ? String(screen).slice(0, 100) : null,
        language ? String(language).slice(0, 20) : null,
        timezone ? String(timezone).slice(0, 60) : null,
        screen_resolution ? String(screen_resolution).slice(0, 40) : null,
        userAgent,
        clientIp ? String(clientIp).slice(0, 80) : null,
        online !== false,
        parsedPending,
        parsedErrors,
        parsedHealth,
      ]
    );

    if (upsertRes.rows[0]) {
      blocked = Boolean(upsertRes.rows[0].blocked);
      blockedReason = upsertRes.rows[0].blocked_reason || null;
      if (!effectiveStoreId && upsertRes.rows[0].store_id) {
        effectiveStoreId = upsertRes.rows[0].store_id;
      }
    }
  } catch (err) {
    // Graceful compatibility if DB has not migrated client_sessions yet
    if (err?.code !== '42P01') {
      console.error('[telemetry] Heartbeat upsert error:', err.message);
    }
  }

  // Only disclose store suspension details & store-targeted broadcasts to
  // callers authenticated for that store.
  let storeSuspended = false;
  let storeSuspendedReason = null;
  if (verifiedStoreId) {
    try {
      const storeRes = await pool.query('SELECT status, suspended_reason FROM stores WHERE id = $1 LIMIT 1', [
        verifiedStoreId,
      ]);
      if (storeRes.rows[0]?.status === 'suspended') {
        storeSuspended = true;
        storeSuspendedReason = storeRes.rows[0].suspended_reason || null;
      }
    } catch (err) {
      if (err?.code !== '42703') {
        console.error('[telemetry] Store suspension lookup error:', err.message);
      }
    }
  }

  const controls = await loadPlatformControls({ storeId: verifiedStoreId, platform: cleanPlatform });

  res.json({
    ok: true,
    server_time: new Date().toISOString(),
    control: {
      blocked,
      blocked_reason: blockedReason,
      store_suspended: storeSuspended,
      store_suspended_reason: storeSuspendedReason,
      ...controls,
    },
  });
});

// GET /api/telemetry/config — fetch remote config, app control & broadcasts natively
router.get('/config', telemetryRateLimiter, async (req, res) => {
  const authedUser = await resolveOptionalAuth(req);
  const storeId = authedUser?.store_id ? Number(authedUser.store_id) : null;
  const platform = normalizePlatform(req.query.platform);
  const installId = typeof req.query.install_id === 'string' ? req.query.install_id.trim().slice(0, 128) : null;

  let clientBlocked = false;
  let clientBlockedReason = null;
  if (installId) {
    try {
      const cRes = await pool.query(
        'SELECT blocked, blocked_reason FROM client_sessions WHERE install_id = $1 LIMIT 1',
        [installId]
      );
      if (cRes.rows[0]?.blocked) {
        clientBlocked = true;
        clientBlockedReason = cRes.rows[0].blocked_reason || null;
      }
    } catch (err) {
      if (err?.code !== '42P01') {
        console.error('[telemetry] Client block check error:', err.message);
      }
    }
  }

  let storeSuspended = false;
  let storeSuspendedReason = null;
  if (storeId) {
    try {
      const sRes = await pool.query('SELECT status, suspended_reason FROM stores WHERE id = $1 LIMIT 1', [storeId]);
      if (sRes.rows[0]?.status === 'suspended') {
        storeSuspended = true;
        storeSuspendedReason = sRes.rows[0].suspended_reason || null;
      }
    } catch (err) {
      if (err?.code !== '42703') {
        console.error('[telemetry] Store status check error:', err.message);
      }
    }
  }

  const controls = await loadPlatformControls({ storeId, platform });

  res.json({
    ...controls,
    client_blocked: clientBlocked,
    client_blocked_reason: clientBlockedReason,
    store_suspended: storeSuspended,
    store_suspended_reason: storeSuspendedReason,
    server_time: new Date().toISOString(),
  });
});

// POST /api/telemetry/broadcasts/:id/event — record impression or click on a broadcast
router.post('/broadcasts/:id/event', telemetryRateLimiter, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid broadcast ID' });

  const type = req.body?.type === 'click' ? 'click' : 'impression';
  const column = type === 'click' ? 'clicks_count' : 'impressions_count';

  try {
    await pool.query(`UPDATE platform_broadcasts SET ${column} = ${column} + 1 WHERE id = $1`, [id]);
  } catch (err) {
    if (err?.code !== '42P01') {
      console.error('[telemetry] Broadcast metric error:', err.message);
    }
  }

  res.json({ ok: true });
});

// GET /api/telemetry/fleet — admin: store-scoped device fleet overview
router.get('/fleet', requireAuth, requireAdmin, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT
       d.id, d.device_id, d.device_name, d.device_type,
       d.app_version, d.last_seen_at, d.paired_at AS created_at,
       s.name AS store_name,
       CASE
         WHEN d.status = 'revoked' THEN 'inactive'
         WHEN d.last_seen_at > now() - interval '5 minutes' THEN 'online'
         WHEN d.last_seen_at > now() - interval '24 hours' THEN 'recent'
         WHEN d.last_seen_at > now() - interval '7 days' THEN 'stale'
         ELSE 'inactive'
       END AS status
     FROM devices d
     LEFT JOIN stores s ON s.id = d.store_id
     WHERE d.store_id = $1
     ORDER BY d.last_seen_at DESC NULLS LAST
     LIMIT 500`,
    [req.user.store_id]
  );

  res.json({ fleet: rows, count: rows.length, as_of: new Date().toISOString() });
});

// GET /api/telemetry/errors/summary — admin: store-scoped error summary
router.get('/errors/summary', requireAuth, requireAdmin, async (req, res) => {
  const parsedDays = parseInt(req.query.days, 10);
  const days = Number.isFinite(parsedDays) ? Math.max(1, Math.min(parsedDays, 30)) : 7;
  const storeId = req.user.store_id;

  const [total, byType, byVersion, topErrors] = await Promise.all([
    pool.query(
      `SELECT COUNT(*) FROM error_reports
       WHERE store_id = $1
         AND created_at > now() - ($2::int * interval '1 day')`,
      [storeId, days]
    ),
    pool.query(
      `SELECT error_type, COUNT(*) as count
       FROM error_reports
       WHERE store_id = $1
         AND created_at > now() - ($2::int * interval '1 day')
       GROUP BY error_type ORDER BY count DESC`,
      [storeId, days]
    ),
    pool.query(
      `SELECT app_version, COUNT(*) as count
       FROM error_reports
       WHERE store_id = $1
         AND created_at > now() - ($2::int * interval '1 day')
       GROUP BY app_version ORDER BY count DESC LIMIT 10`,
      [storeId, days]
    ),
    pool.query(
      `SELECT fingerprint, error_type, error_message, COUNT(*) as occurrences,
              MAX(created_at) as last_seen
       FROM error_reports
       WHERE store_id = $1
         AND created_at > now() - ($2::int * interval '1 day')
       GROUP BY fingerprint, error_type, error_message
       ORDER BY occurrences DESC
       LIMIT 20`,
      [storeId, days]
    ),
  ]);

  res.json({
    period_days: days,
    total_errors: parseInt(total.rows[0].count, 10),
    by_type: byType.rows,
    by_version: byVersion.rows,
    top_errors: topErrors.rows,
  });
});

module.exports = wrapRouter(router);
