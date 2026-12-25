const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const { JWT_SECRET, timingSafeHexEquals } = require('./auth');
const { clientIp } = require('./rateLimit');

const DEFAULT_EMAIL = 'owner@magida.app';

let _notConfiguredNoticePrinted = false;

// Brute-force protection for direct `x-command-center-key` / auth failures on
// all Command Center routes (not only /auth/login).
const KEY_FAIL_WINDOW_MS = 15 * 60 * 1000;
const KEY_FAIL_MAX = 10;
const failedKeyAttempts = new Map();

function checkKeyRateLimit(ip) {
  const now = Date.now();
  const entry = failedKeyAttempts.get(ip);
  if (!entry || entry.resetAt <= now) return { allowed: true };
  if (entry.count >= KEY_FAIL_MAX) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { allowed: true };
}

function recordKeyFailure(ip) {
  const now = Date.now();
  const entry = failedKeyAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    failedKeyAttempts.set(ip, { count: 1, resetAt: now + KEY_FAIL_WINDOW_MS });
  } else {
    entry.count += 1;
  }
  if (failedKeyAttempts.size > 5000) {
    for (const [k, v] of failedKeyAttempts) {
      if (v.resetAt <= now) failedKeyAttempts.delete(k);
    }
    while (failedKeyAttempts.size > 5000) {
      const oldestKey = failedKeyAttempts.keys().next().value;
      if (oldestKey === undefined) break;
      failedKeyAttempts.delete(oldestKey);
    }
  }
}

function clearKeyFailures(ip) {
  failedKeyAttempts.delete(ip);
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function timingSafeStringMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return timingSafeHexEquals(sha256Hex(a), sha256Hex(b));
}

/**
 * Command Center credentials come only from the environment.
 *
 * There used to be a built-in fallback password, accepted whenever NODE_ENV was
 * not 'production'. A LAN Hub started with start-magida-hub.cmd never sets
 * NODE_ENV, so every such Hub exposed platform super-admin on the shop's wifi
 * behind a password published in this repository, and let any store admin in
 * as well. With nothing configured the Command Center is now simply off.
 */
function getConfiguredAuth() {
  const email = (process.env.SUPER_ADMIN_EMAIL || DEFAULT_EMAIL).trim().toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD ? process.env.SUPER_ADMIN_PASSWORD.trim() : '';
  const accessKey = process.env.SUPER_ADMIN_KEY ? process.env.SUPER_ADMIN_KEY.trim() : '';
  const allowStoreAdmin = String(process.env.SUPER_ADMIN_ALLOW_STORE_ADMIN || '').toLowerCase() === 'true';
  const hasExplicitCreds = Boolean(password || accessKey || allowStoreAdmin);

  if (!hasExplicitCreds && !_notConfiguredNoticePrinted && process.env.NODE_ENV !== 'test') {
    _notConfiguredNoticePrinted = true;
    console.info(
      '[command-center] Disabled: set SUPER_ADMIN_PASSWORD or SUPER_ADMIN_KEY (or SUPER_ADMIN_ALLOW_STORE_ADMIN=true) in backend/.env to enable it.'
    );
  }

  return { email, password, accessKey, allowStoreAdmin, hasExplicitCreds };
}

function extractClientIp(req) {
  return clientIp(req);
}

/**
 * Verify Command Center credentials (email+password OR master access_key).
 */
async function verifySuperAdminCredentials({ email, password, access_key }) {
  const cfg = getConfiguredAuth();

  if (!cfg.hasExplicitCreds) {
    return {
      ok: false,
      status: 503,
      error:
        'Command Center authentication is not configured on this server. Set SUPER_ADMIN_PASSWORD, SUPER_ADMIN_KEY, or SUPER_ADMIN_ALLOW_STORE_ADMIN=true.',
    };
  }

  // 1. Access-key authentication path
  if (access_key !== undefined && access_key !== null && String(access_key).trim() !== '') {
    if (!cfg.accessKey) {
      return { ok: false, status: 401, error: 'Master access key login is not enabled on this server' };
    }
    if (timingSafeStringMatch(String(access_key).trim(), cfg.accessKey)) {
      return {
        ok: true,
        admin: { email: cfg.email, name: 'Platform Owner', auth_method: 'access_key' },
      };
    }
    return { ok: false, status: 401, error: 'Invalid master access key' };
  }

  // 2. Email + Password path
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const rawPassword = typeof password === 'string' ? password : '';
  if (!cleanEmail || !rawPassword) {
    return { ok: false, status: 400, error: 'Email and password (or master access key) are required' };
  }

  // 2a. Check configured Super-Admin email & password
  if (cfg.password && cleanEmail === cfg.email) {
    const isBcrypt = /^\$2[aby]\$/.test(cfg.password);
    const valid = isBcrypt
      ? await bcrypt.compare(rawPassword, cfg.password)
      : timingSafeStringMatch(rawPassword, cfg.password);
    if (valid) {
      return {
        ok: true,
        admin: { email: cfg.email, name: 'Platform Owner', auth_method: 'password' },
      };
    }
  }

  // 2b. Store administrators, only when the operator has explicitly allowed it.
  if (cfg.allowStoreAdmin) {
    try {
      const { rows } = await pool.query(
        `SELECT id, name, email, password_hash, is_passwordless
         FROM users
         WHERE lower(email) = lower($1)
           AND role = 'admin'
           AND active = true
           AND NOT is_preset
         LIMIT 1`,
        [cleanEmail]
      );
      const user = rows[0];
      if (user && !user.is_passwordless && user.password_hash) {
        const match = await bcrypt.compare(rawPassword, user.password_hash);
        if (match) {
          return {
            ok: true,
            admin: { email: user.email, name: user.name || 'Platform Admin', auth_method: 'store_admin' },
          };
        }
      }
    } catch {
      // Ignore DB lookup fallback error and fail closed below
    }
  }

  return { ok: false, status: 401, error: 'Invalid Command Center credentials' };
}

function signSuperAdminToken({ email, name }) {
  const jti = crypto.randomUUID();
  return jwt.sign(
    {
      type: 'magida_super_admin',
      email,
      name: name || 'Platform Owner',
      jti,
    },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '12h' }
  );
}

async function requireSuperAdmin(req, res, next) {
  const cfg = getConfiguredAuth();

  if (!cfg.hasExplicitCreds) {
    return res.status(503).json({
      error: 'Command Center authentication is not configured on this server.',
    });
  }

  // Allow direct header key auth when SUPER_ADMIN_KEY is configured (rate-limited against brute force)
  const headerKey = req.headers['x-command-center-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    const ip = extractClientIp(req);
    const limit = checkKeyRateLimit(ip);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      return res.status(429).json({
        error: 'Too many invalid Command Center key attempts. Please wait before trying again.',
        retryAfterSeconds: limit.retryAfterSeconds,
      });
    }
    if (cfg.accessKey && timingSafeStringMatch(headerKey.trim(), cfg.accessKey)) {
      clearKeyFailures(ip);
      req.superAdmin = { email: cfg.email, name: 'Platform Owner', jti: null, exp: null };
      return next();
    }
    recordKeyFailure(ip);
    return res.status(401).json({ error: 'Invalid Command Center access key' });
  }

  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token) {
    return res.status(401).json({ error: 'Command Center authentication required' });
  }

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'Invalid or expired Command Center session' });
  }

  if (!payload || payload.type !== 'magida_super_admin' || !payload.email) {
    return res.status(403).json({ error: 'Super-admin Command Center privileges required' });
  }

  if (payload.jti) {
    try {
      const revoked = await pool.query('SELECT 1 FROM revoked_tokens WHERE jti = $1 LIMIT 1', [payload.jti]);
      if (revoked.rows[0]) {
        return res.status(401).json({ error: 'Command Center session has been signed out' });
      }
    } catch (err) {
      console.error('[command-center] Revocation check failed:', err.message);
      return res.status(500).json({ error: 'Security verification failed' });
    }
  }

  req.superAdmin = {
    email: payload.email,
    name: payload.name || 'Platform Owner',
    jti: payload.jti || null,
    exp: payload.exp || null,
  };
  next();
}

function recordPlatformAudit(actorEmail, action, targetType = null, targetId = null, details = null, req = null) {
  const ip = extractClientIp(req);
  pool
    .query(
      `INSERT INTO platform_audit_logs (actor_email, action, target_type, target_id, details, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        String(actorEmail || 'owner@magida.app').slice(0, 120),
        String(action).slice(0, 120),
        targetType ? String(targetType).slice(0, 40) : null,
        targetId !== null && targetId !== undefined ? String(targetId).slice(0, 120) : null,
        details ? JSON.stringify(details) : null,
        ip ? String(ip).slice(0, 80) : null,
      ]
    )
    .catch((err) => {
      if (err?.code !== '42P01') {
        console.error('[command-center] Audit log insert error:', err.message);
      }
    });
}

module.exports = {
  verifySuperAdminCredentials,
  signSuperAdminToken,
  requireSuperAdmin,
  recordPlatformAudit,
  extractClientIp,
};
