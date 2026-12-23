/**
 * MAGIDA — APK Download Tracking Proxy
 *
 * Routes:
 *   GET /api/downloads/magida.apk
 *     → Counts the download, then redirects to the actual APK on tchuekam.com.
 *   GET /api/downloads/stats
 *     → Admin-only: download statistics by version/date/source
 *   GET /api/downloads/manifest
 *     → Publicly accessible. Returns the latest.json manifest (cached 10min per channel).
 */

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pool = require('../db');
const { getAppVersion, getVersionCode, BUILD_TIME } = require('../lib/version');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { wrapRouter } = require('../middleware/asyncHandler');
const { clientIp } = require('../middleware/rateLimit');

const router = express.Router();

const RELEASES_DIR = path.resolve(__dirname, '../releases');
const DEFAULT_APK_BASE =
  'https://github.com/Tchuekam/Wholesale-and-retail-Store-management-System/releases/latest/download';
const APK_BASE = (process.env.APK_BASE_URL || DEFAULT_APK_BASE).replace(/\/+$/, '');
const GITHUB_RELEASES_BASE = 'https://github.com/Tchuekam/Wholesale-and-retail-Store-management-System/releases';
const MANIFEST_CACHE_MS = 10 * 60 * 1000; // 10 minutes
const ALLOWED_CHANNELS = new Set(['production', 'beta', 'staging']);
const ALLOWED_SOURCES = new Set(['website', 'qr', 'direct', 'app_update_banner', 'admin_portal']);
const VALID_VERSION_RE = /^(latest|\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]{1,20})?)$/;

/** @type {Map<string, { data: any, fetched_at: number }>} */
const manifestCache = new Map();

function sanitizeChannel(raw) {
  const c = String(raw || 'production').trim().toLowerCase();
  return ALLOWED_CHANNELS.has(c) ? c : 'production';
}

function sanitizeVersion(raw) {
  const v = String(raw || 'latest').trim();
  return VALID_VERSION_RE.test(v) ? v : 'latest';
}

function sanitizeSource(raw) {
  const s = String(raw || 'direct').trim().toLowerCase().slice(0, 50);
  if (ALLOWED_SOURCES.has(s)) return s;
  return /^[a-z0-9_-]{1,50}$/.test(s) ? s : 'direct';
}

function hashIp(ip) {
  if (!ip) return null;
  return crypto.createHash('sha256').update(ip + 'magida-salt').digest('hex').slice(0, 16);
}

function getClientIp(req) {
  return clientIp(req);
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

// GET /api/downloads/magida.apk — counted redirect (allowlisted channel & version only)
router.get('/magida.apk', async (req, res) => {
  const source = sanitizeSource(req.query.source);
  const version = sanitizeVersion(req.query.version);
  const channel = sanitizeChannel(req.query.channel);
  const userAgent = req.headers['user-agent'] || '';
  const ip = getClientIp(req);
  const ipHash = hashIp(ip);
  const platform = detectPlatform(userAgent);
  const referrer = String(req.headers.referer || '').slice(0, 200) || null;

  const apkName = version === 'latest' ? 'MAGIDA-latest.apk' : `MAGIDA-${version}.apk`;

  pool
    .query(
      `INSERT INTO downloads (version, source, platform, user_agent, ip_hash, referrer, channel)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [version, source, platform, userAgent.slice(0, 500), ipHash, referrer, channel]
    )
    .catch((err) => {
      console.error('[downloads] Failed to record download:', err.message);
    });

  // Prefer streaming the signed APK bundled in backend/releases/ directly (same-origin,
  // zero external CDN dependency, works on Railway AND offline local Store Hubs).
  const candidateFiles =
    version === 'latest' ? ['MAGIDA-latest.apk'] : [path.basename(apkName), 'MAGIDA-latest.apk'];
  for (const filename of candidateFiles) {
    const localPath = path.join(RELEASES_DIR, filename);
    if (localPath.startsWith(RELEASES_DIR) && fs.existsSync(localPath)) {
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(apkName)}"`);
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.sendFile(localPath);
    }
  }

  const isDefaultGithub = APK_BASE === DEFAULT_APK_BASE;
  const channelPath = !isDefaultGithub && channel !== 'production' ? `/${channel}` : '';
  const redirectUrl =
    isDefaultGithub && version !== 'latest'
      ? `${GITHUB_RELEASES_BASE}/download/v${version}/${apkName}`
      : `${APK_BASE}${channelPath}/${apkName}`;

  res.redirect(302, redirectUrl);
});

// GET /api/downloads/manifest — returns canonical latest.json (local bundled release first, then remote fallback)
router.get('/manifest', async (req, res) => {
  const channel = sanitizeChannel(req.query.channel);
  const now = Date.now();
  const origin = `${req.protocol}://${req.get('host')}`;

  function normalizeManifest(raw) {
    const version = String(raw?.versionName || raw?.version || getAppVersion()).trim();
    const versionCode = Number(raw?.versionCode) || getVersionCode(version);
    const rawUrl = String(raw?.url || raw?.downloadUrl || '/downloads/MAGIDA-latest.apk').trim();
    const absoluteUrl = /^https?:\/\//i.test(rawUrl)
      ? rawUrl
      : `${origin}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
    const bytes = Number(raw?.bytes || raw?.sizeBytes) || null;
    const size = raw?.size || (bytes ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : undefined);
    return {
      ...raw,
      version,
      versionName: version,
      versionCode,
      url: absoluteUrl,
      downloadUrl: absoluteUrl,
      ...(bytes ? { bytes, sizeBytes: bytes } : {}),
      ...(size ? { size } : {}),
      minAndroid: raw?.minAndroid || '5.1',
      channel,
    };
  }

  const localManifestPath = path.join(RELEASES_DIR, 'latest.json');
  if (fs.existsSync(localManifestPath)) {
    try {
      const localManifest = JSON.parse(fs.readFileSync(localManifestPath, 'utf8').replace(/^\uFEFF/, ''));
      return res.json(normalizeManifest(localManifest));
    } catch {
      // fall through
    }
  }

  const cached = manifestCache.get(channel);

  if (cached && now - cached.fetched_at < MANIFEST_CACHE_MS) {
    return res.json(normalizeManifest(cached.data));
  }

  try {
    const isDefaultGithub = APK_BASE === DEFAULT_APK_BASE;
    const channelPath = !isDefaultGithub && channel !== 'production' ? `/${channel}` : '';
    const response = await fetch(`${APK_BASE}${channelPath}/latest.json?t=${now}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Failed to fetch manifest: ${response.status}`);
    const manifest = await response.json();
    manifestCache.set(channel, { data: manifest, fetched_at: now });
    res.json(normalizeManifest(manifest));
  } catch (err) {
    if (cached) {
      return res.json({ ...normalizeManifest(cached.data), stale: true });
    }
    const version = getAppVersion();
    res.status(200).json(
      normalizeManifest({
        versionName: version,
        versionCode: getVersionCode(version),
        minAndroid: '5.1',
        url: '/downloads/MAGIDA-latest.apk',
        channel,
        releasedAt: BUILD_TIME,
        fallback: true,
      })
    );
  }
});

// GET /api/downloads/stats — admin only
router.get('/stats', requireAuth, requireAdmin, async (req, res) => {
  const parsedDays = parseInt(req.query.days, 10);
  const days = Number.isFinite(parsedDays) ? Math.max(1, Math.min(parsedDays, 90)) : 30;

  const [total, byVersion, bySource, byPlatform, byDay] = await Promise.all([
    pool.query(`SELECT COUNT(*) FROM downloads WHERE created_at > now() - ($1::int * interval '1 day')`, [days]),
    pool.query(
      `SELECT version, COUNT(*) as count
       FROM downloads
       WHERE created_at > now() - ($1::int * interval '1 day')
       GROUP BY version
       ORDER BY count DESC
       LIMIT 20`,
      [days]
    ),
    pool.query(
      `SELECT source, COUNT(*) as count
       FROM downloads
       WHERE created_at > now() - ($1::int * interval '1 day')
       GROUP BY source
       ORDER BY count DESC`,
      [days]
    ),
    pool.query(
      `SELECT platform, COUNT(*) as count
       FROM downloads
       WHERE created_at > now() - ($1::int * interval '1 day')
       GROUP BY platform
       ORDER BY count DESC`,
      [days]
    ),
    pool.query(
      `SELECT DATE(created_at) as date, COUNT(*) as count
       FROM downloads
       WHERE created_at > now() - ($1::int * interval '1 day')
       GROUP BY DATE(created_at)
       ORDER BY date DESC
       LIMIT 30`,
      [days]
    ),
  ]);

  res.json({
    period_days: days,
    total_downloads: parseInt(total.rows[0].count, 10),
    by_version: byVersion.rows,
    by_source: bySource.rows,
    by_platform: byPlatform.rows,
    by_day: byDay.rows,
  });
});

module.exports = wrapRouter(router);
