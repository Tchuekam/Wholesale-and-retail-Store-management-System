/**
 * MAGIDA — Backend Telemetry Routes
 *
 * Routes:
 *   POST /api/telemetry/errors   — receive error reports from devices (rate-limited)
 *   POST /api/telemetry/heartbeat — device heartbeat (rate-limited)
 *   GET  /api/telemetry/fleet    — admin: store device fleet overview
 *   GET  /api/telemetry/errors/summary — admin: store error statistics
 */

const express = require('express');
const pool = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { telemetryRateLimiter } = require('../middleware/rateLimit');
const { wrapRouter } = require('../middleware/asyncHandler');

const router = express.Router();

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

  const parsedStoreId = store_id ? parseInt(store_id, 10) : null;
  const safe = {
    error_id: String(error_id).slice(0, 64),
    install_id: install_id ? String(install_id).slice(0, 64) : null,
    device_id: device_id ? String(device_id).slice(0, 64) : null,
    session_id: session_id ? String(session_id).slice(0, 64) : null,
    store_id: Number.isSafeInteger(parsedStoreId) && parsedStoreId > 0 ? parsedStoreId : null,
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

// POST /api/telemetry/heartbeat — device heartbeat with health metrics
router.post('/heartbeat', telemetryRateLimiter, async (req, res) => {
  const { install_id, device_id, app_version } = req.body;

  if (!install_id) {
    return res.status(400).json({ error: 'install_id required' });
  }

  if (device_id) {
    await pool
      .query(
        `UPDATE devices
         SET last_seen_at = now(),
             app_version = COALESCE($1, app_version),
             install_id = COALESCE($2, install_id)
         WHERE device_id = $3 AND status = 'active'`,
        [
          app_version ? String(app_version).slice(0, 20) : null,
          String(install_id).slice(0, 64),
          String(device_id).slice(0, 128),
        ]
      )
      .catch(() => {});
  }

  res.json({
    ok: true,
    server_time: new Date().toISOString(),
  });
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
       WHERE (store_id = $1 OR store_id IS NULL)
         AND created_at > now() - ($2::int * interval '1 day')`,
      [storeId, days]
    ),
    pool.query(
      `SELECT error_type, COUNT(*) as count
       FROM error_reports
       WHERE (store_id = $1 OR store_id IS NULL)
         AND created_at > now() - ($2::int * interval '1 day')
       GROUP BY error_type ORDER BY count DESC`,
      [storeId, days]
    ),
    pool.query(
      `SELECT app_version, COUNT(*) as count
       FROM error_reports
       WHERE (store_id = $1 OR store_id IS NULL)
         AND created_at > now() - ($2::int * interval '1 day')
       GROUP BY app_version ORDER BY count DESC LIMIT 10`,
      [storeId, days]
    ),
    pool.query(
      `SELECT fingerprint, error_type, error_message, COUNT(*) as occurrences,
              MAX(created_at) as last_seen
       FROM error_reports
       WHERE (store_id = $1 OR store_id IS NULL)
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
