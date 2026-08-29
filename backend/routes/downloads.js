/**
 * MAGIDA — APK Download Tracking Proxy
 *
 * Routes:
 *   GET /api/downloads/magida.apk
 *     → Counts the download, then redirects to the actual APK on tchuekam.com.
 *     Query params:
 *       source=website|qr|direct|app_update_banner|admin_portal
 *       version=latest|1.4.0 (default: latest)
 *       channel=production|beta (default: production)
 *
 *   GET /api/downloads/stats
 *     → Admin-only: download statistics by version/date/source
 *
 *   GET /api/downloads/manifest
 *     → Publicly accessible. Returns the latest.json manifest (cached 10min).
 *
 * Privacy:
 *   - IP addresses are SHA-256 hashed before storage. Never stored raw.
 *   - User-Agent stored for platform detection only.
 */

const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

const APK_BASE = 'https://tchuekam.com/downloads/magida';
const MANIFEST_CACHE_MS = 10 * 60 * 1000; // 10 minutes

let _manifestCache = { data: null, fetched_at: 0 };

function hashIp(ip) {
  if (!ip) return null;
  return crypto.createHash('sha256').update(ip + 'magida-salt').digest('hex').slice(0, 16);
}

function getClientIp(req) {
  return (
    req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
    req.headers['x-real-ip'] ||
    req.socket?.remoteAddress ||
    null
  );
}

function detectPlatform(userAgent = '') {
  const ua = userAgent.toLowerCase();
  if (ua.includes('android')) return 'android';
  if (ua.includes('iphone') || ua.includes('ipad')) return 'ios';
  if (ua.includes('windows')) return 'windows';
  if (ua.includes('mac')) return 'mac';
  if (ua.includes('linux')) return 'linux';
  return 'unknown';
}

// GET /api/downloads/magida.apk — counted redirect
router.get('/magida.apk', async (req, res) => {
  const source = String(req.query.source || 'direct').slice(0, 50);
  const version = String(req.query.version || 'latest').slice(0, 20);
  const channel = String(req.query.channel || 'production').slice(0, 20);
  const userAgent = req.headers['user-agent'] || '';
  const ip = getClientIp(req);
  const ipHash = hashIp(ip);
  const platform = detectPlatform(userAgent);
  const referrer = String(req.headers.referer || '').slice(0, 200) || null;

  // Build redirect URL
  const channelPath = channel === 'production' ? '' : `/${channel}`;
  const apkName = version === 'latest' ? 'MAGIDA-latest.apk' : `MAGIDA-${version}.apk`;
  const redirectUrl = `${APK_BASE}${channelPath}/${apkName}`;

  // Record download asynchronously (don't block the redirect)
  pool.query(
    `INSERT INTO downloads (version, source, platform, user_agent, ip_hash, referrer, channel)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [version, source, platform, userAgent.slice(0, 500), ipHash, referrer, channel]
  ).catch((err) => {
    console.error('[downloads] Failed to record download:', err.message);
  });

  // Redirect immediately — do not wait for DB
  res.redirect(302, redirectUrl);
});

// GET /api/downloads/manifest — returns latest.json with caching
router.get('/manifest', async (req, res) => {
  const channel = String(req.query.channel || 'production').slice(0, 20);
  const now = Date.now();

  if (_manifestCache.data && now - _manifestCache.fetched_at < MANIFEST_CACHE_MS) {
    return res.json(_manifestCache.data);
  }

  try {
    const channelPath = channel === 'production' ? '' : `/${channel}`;
    const response = await fetch(`${APK_BASE}${channelPath}/latest.json?t=${now}`);
    if (!response.ok) throw new Error(`Failed to fetch manifest: ${response.status}`);
    const manifest = await response.json();
    _manifestCache = { data: manifest, fetched_at: now };
    res.json(manifest);
  } catch (err) {
    if (_manifestCache.data) {
      return res.json({ ..._manifestCache.data, stale: true });
    }
    res.status(502).json({ error: 'Could not fetch release manifest' });
  }
});

// GET /api/downloads/stats — admin only
router.get('/stats', requireAuth, requireAdmin, async (req, res) => {
  try {
    const days = Math.min(parseInt(req.query.days) || 30, 90);

    const [total, byVersion, bySource, byPlatform, byDay] = await Promise.all([
      pool.query(`SELECT COUNT(*) FROM downloads WHERE created_at > now() - interval '${days} days'`),

      pool.query(`
        SELECT version, COUNT(*) as count
        FROM downloads
        WHERE created_at > now() - interval '${days} days'
        GROUP BY version
        ORDER BY count DESC
        LIMIT 20
      `),

      pool.query(`
        SELECT source, COUNT(*) as count
        FROM downloads
        WHERE created_at > now() - interval '${days} days'
        GROUP BY source
        ORDER BY count DESC
      `),

      pool.query(`
        SELECT platform, COUNT(*) as count
        FROM downloads
        WHERE created_at > now() - interval '${days} days'
        GROUP BY platform
        ORDER BY count DESC
      `),

      pool.query(`
        SELECT DATE(created_at) as date, COUNT(*) as count
        FROM downloads
        WHERE created_at > now() - interval '${days} days'
        GROUP BY DATE(created_at)
        ORDER BY date DESC
        LIMIT 30
      `),
    ]);

    res.json({
      period_days: days,
      total_downloads: parseInt(total.rows[0].count),
      by_version: byVersion.rows,
      by_source: bySource.rows,
      by_platform: byPlatform.rows,
      by_day: byDay.rows,
    });
  } catch (err) {
    console.error('[downloads] Stats error:', err);
    res.status(500).json({ error: 'Could not fetch download stats' });
  }
});

module.exports = router;
