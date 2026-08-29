/**
 * MAGIDA — Backend Telemetry Routes
 *
 * Routes:
 *   POST /api/telemetry/errors   — receive error reports from devices
 *   POST /api/telemetry/heartbeat — device heartbeat (fallback if Supabase unavailable)
 *   GET  /api/telemetry/fleet    — admin: all installations + health scores
 *   GET  /api/telemetry/errors/summary — admin: error statistics
 */

const express = require('express');
const pool = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// POST /api/telemetry/errors — receive device error reports
router.post('/errors', async (req, res) => {
  try {
    const {
      error_id, install_id, device_id, session_id, store_id,
      app_version, platform, screen, error_type, message, fingerprint,
    } = req.body;

    if (!error_id || !error_type || !message) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Sanitize
    const safe = {
      error_id: String(error_id).slice(0, 64),
      install_id: install_id ? String(install_id).slice(0, 64) : null,
      device_id: device_id ? String(device_id).slice(0, 64) : null,
      session_id: session_id ? String(session_id).slice(0, 64) : null,
      store_id: store_id ? parseInt(store_id) || null : null,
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
        safe.error_id, safe.install_id, safe.device_id, safe.session_id, safe.store_id,
        safe.app_version, safe.platform, safe.screen, safe.error_type, safe.message, safe.fingerprint,
      ]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('[telemetry] Error report failed:', err.message);
    res.status(500).json({ error: 'Could not record error report' });
  }
});

// POST /api/telemetry/heartbeat — device heartbeat with health metrics
router.post('/heartbeat', async (req, res) => {
  try {
    const {
      install_id, device_id, store_id, app_version, platform, language,
      sync_success_count, sync_fail_count, error_count, health_score,
      network_state, last_sync_at,
    } = req.body;

    if (!install_id) {
      return res.status(400).json({ error: 'install_id required' });
    }

    // Upsert into local error_reports for fleet visibility
    // (full device registry lives in Supabase via remoteControl.ts)
    // Here we just update last_active in the devices table if paired
    if (device_id) {
      await pool.query(
        `UPDATE devices
         SET last_seen_at = now(), app_version = COALESCE($1, app_version)
         WHERE device_id = $2`,
        [app_version, device_id]
      ).catch(() => {}); // Non-fatal if device not in local DB
    }

    res.json({
      ok: true,
      server_time: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[telemetry] Heartbeat failed:', err.message);
    res.status(500).json({ error: 'Heartbeat failed' });
  }
});

// GET /api/telemetry/fleet — admin: device fleet overview
router.get('/fleet', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT
        d.id, d.device_id, d.device_name, d.device_type,
        d.app_version, d.last_seen_at, d.created_at,
        s.name AS store_name,
        CASE
          WHEN d.last_seen_at > now() - interval '5 minutes' THEN 'online'
          WHEN d.last_seen_at > now() - interval '24 hours' THEN 'recent'
          WHEN d.last_seen_at > now() - interval '7 days' THEN 'stale'
          ELSE 'inactive'
        END AS status
      FROM devices d
      LEFT JOIN stores s ON s.id = d.store_id
      ORDER BY d.last_seen_at DESC NULLS LAST
      LIMIT 500
    `);

    res.json({ fleet: rows, count: rows.length, as_of: new Date().toISOString() });
  } catch (err) {
    console.error('[telemetry] Fleet query failed:', err.message);
    res.status(500).json({ error: 'Could not fetch fleet data' });
  }
});

// GET /api/telemetry/errors/summary — admin: error summary
router.get('/errors/summary', requireAuth, requireAdmin, async (req, res) => {
  try {
    const days = Math.min(parseInt(req.query.days) || 7, 30);

    const [total, byType, byVersion, topErrors] = await Promise.all([
      pool.query(
        `SELECT COUNT(*) FROM error_reports WHERE created_at > now() - interval '${days} days'`
      ),
      pool.query(`
        SELECT error_type, COUNT(*) as count
        FROM error_reports
        WHERE created_at > now() - interval '${days} days'
        GROUP BY error_type ORDER BY count DESC
      `),
      pool.query(`
        SELECT app_version, COUNT(*) as count
        FROM error_reports
        WHERE created_at > now() - interval '${days} days'
        GROUP BY app_version ORDER BY count DESC LIMIT 10
      `),
      pool.query(`
        SELECT fingerprint, error_type, error_message, COUNT(*) as occurrences,
               MAX(created_at) as last_seen
        FROM error_reports
        WHERE created_at > now() - interval '${days} days'
        GROUP BY fingerprint, error_type, error_message
        ORDER BY occurrences DESC
        LIMIT 20
      `),
    ]);

    res.json({
      period_days: days,
      total_errors: parseInt(total.rows[0].count),
      by_type: byType.rows,
      by_version: byVersion.rows,
      top_errors: topErrors.rows,
    });
  } catch (err) {
    console.error('[telemetry] Error summary failed:', err.message);
    res.status(500).json({ error: 'Could not fetch error summary' });
  }
});

module.exports = router;
