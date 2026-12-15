const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const { JWT_SECRET, timingSafeHexEquals } = require('./auth');

const DEFAULT_DEV_EMAIL = 'owner@magida.app';
const DEFAULT_DEV_PASS = 'magida-owner-2026';

let _devNoticePrinted = false;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function timingSafeStringMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return timingSafeHexEquals(sha256Hex(a), sha256Hex(b));
}

function getConfiguredAuth() {
  const email = (process.env.SUPER_ADMIN_EMAIL || DEFAULT_DEV_EMAIL).trim().toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD ? process.env.SUPER_ADMIN_PASSWORD.trim() : '';
  const accessKey = process.env.SUPER_ADMIN_KEY ? process.env.SUPER_ADMIN_KEY.trim() : '';
  const allowStoreAdmin = String(process.env.SUPER_ADMIN_ALLOW_STORE_ADMIN || '').toLowerCase() === 'true';
  const isProd = process.env.NODE_ENV === 'production';
  const hasExplicitCreds = Boolean(password || accessKey || allowStoreAdmin);

  if (!isProd && !password && !accessKey && !_devNoticePrinted && process.env.NODE_ENV !== 'test') {
    _devNoticePrinted = true;
    console.info(
      `[command-center] Dev mode active — sign in at /command-center with ${email} / ${DEFAULT_DEV_PASS} (set SUPER_ADMIN_PASSWORD or SUPER_ADMIN_KEY in .env for production).`
    );
  }

  return {
    email,
    password: password || (!isProd && !accessKey ? DEFAULT_DEV_PASS : ''),
    accessKey,
    allowStoreAdmin,
    isProd,
    hasExplicitCreds,
    isDevDefault: !isProd && !password && !accessKey,
  };
}

function extractClientIp(req) {
  const forwarded = req?.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req?.ip || req?.socket?.remoteAddress || null;
}

/**
 * Verify Command Center credentials (email+password OR master access_key).
 */
async function verifySuperAdminCredentials({ email, password, access_key }) {
  const cfg = getConfiguredAuth();

  if (cfg.isProd && !cfg.hasExplicitCreds) {
    return {
      ok: false,
      status: 503,
      error:
        'Command Center authentication is not configured in production. Set SUPER_ADMIN_PASSWORD, SUPER_ADMIN_KEY, or SUPER_ADMIN_ALLOW_STORE_ADMIN=true.',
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

  // 2b. Optional Store Admin fallback (when explicitly enabled or in dev fallback mode)
  if (cfg.allowStoreAdmin || cfg.isDevDefault) {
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

  if (cfg.isProd && !cfg.hasExplicitCreds) {
    return res.status(503).json({
      error: 'Command Center authentication is not configured on this server.',
    });
  }

  // Allow direct header key auth when SUPER_ADMIN_KEY is configured
  const headerKey = req.headers['x-command-center-key'];
  if (typeof headerKey === 'string' && headerKey.trim() && cfg.accessKey) {
    if (timingSafeStringMatch(headerKey.trim(), cfg.accessKey)) {
      req.superAdmin = { email: cfg.email, name: 'Platform Owner', jti: null, exp: null };
      return next();
    }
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
