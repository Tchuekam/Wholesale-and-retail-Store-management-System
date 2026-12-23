const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const pool = require('../db');

const INSECURE_DEFAULT_SECRET = 'change-this-secret-in-production';

function resolveJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim() && process.env.JWT_SECRET !== INSECURE_DEFAULT_SECRET) {
    return process.env.JWT_SECRET.trim();
  }
  // In strict production (`NODE_ENV=production`), assertProductionSecrets() enforces an explicit env secret.
  // In tests (`NODE_ENV=test`), avoid mutating the filesystem.
  // On local Windows/LAN Store Hubs launched via start-magida-hub.cmd without `.env`,
  // auto-generate and persist a unique per-install 48-byte hex secret instead of signing
  // every shop's tokens with a public placeholder string.
  if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
    const secretFile = path.join(__dirname, '..', '.jwt-secret');
    try {
      if (fs.existsSync(secretFile)) {
        const stored = fs.readFileSync(secretFile, 'utf8').trim();
        if (stored.length >= 32) return stored;
      }
      const generated = crypto.randomBytes(48).toString('hex');
      fs.writeFileSync(secretFile, `${generated}\n`, { mode: 0o600 });
      console.info('[auth] Generated unique local Hub JWT secret in backend/.jwt-secret');
      return generated;
    } catch {
      // Fall through to warning below if filesystem is read-only
    }
  }
  return process.env.JWT_SECRET || INSECURE_DEFAULT_SECRET;
}

const JWT_SECRET = resolveJwtSecret();

if (JWT_SECRET === INSECURE_DEFAULT_SECRET) {
  console.warn(
    '[auth] JWT_SECRET is not set or uses the default placeholder — ' +
      'set a strong random JWT_SECRET (>= 32 chars) in .env before running in production.'
  );
}

/**
 * Validate production secret strength during server startup.
 * Refuses to boot in strict production (`NODE_ENV=production`) with a weak or
 * default JWT secret unless ALLOW_INSECURE_JWT_SECRET=true is explicitly set.
 */
function assertProductionSecrets() {
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.ALLOW_INSECURE_JWT_SECRET !== 'true' &&
    (!process.env.JWT_SECRET ||
      process.env.JWT_SECRET === INSECURE_DEFAULT_SECRET ||
      process.env.JWT_SECRET.trim().length < 24)
  ) {
    throw new Error(
      '[auth] Refusing to start in production without a strong JWT_SECRET (>= 24 characters). ' +
        'Generate one with `openssl rand -hex 32` and set JWT_SECRET in backend/.env.'
    );
  }
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function timingSafeHexEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * Mint a signed user JWT carrying a unique `jti` (for per-token logout
 * revocation) and `tv` (user `token_version`, for instant global revocation on
 * password/PIN change, deactivation, role downgrade, or logout-all).
 */
function signUserToken(payload, { tokenVersion = 1, expiresIn = '30d', deviceId = null, authMethod = null } = {}) {
  const jti = crypto.randomUUID();
  const resolvedDeviceId = deviceId || payload?.device_id || null;
  const resolvedAuthMethod = authMethod || payload?.auth_method || null;
  const claims = {
    ...payload,
    ...(resolvedDeviceId ? { device_id: String(resolvedDeviceId).slice(0, 128) } : {}),
    ...(resolvedAuthMethod ? { auth_method: resolvedAuthMethod } : {}),
    jti,
    tv: Number(tokenVersion ?? 1),
  };
  return jwt.sign(claims, JWT_SECRET, { algorithm: 'HS256', expiresIn });
}

/**
 * Check whether a store has been suspended by the platform owner.
 * Gracefully skips if the `status` column does not exist yet on an unmigrated DB.
 */
async function checkStoreActive(db, storeId) {
  if (!storeId) return { ok: true };
  try {
    const res = await db.query('SELECT status, suspended_reason FROM stores WHERE id = $1 LIMIT 1', [storeId]);
    const store = res.rows[0];
    if (store && store.status === 'suspended') {
      return {
        ok: false,
        status: 403,
        error: store.suspended_reason
          ? `Store access suspended: ${store.suspended_reason}`
          : 'Store access has been suspended by platform administrator',
      };
    }
    return { ok: true };
  } catch (err) {
    // 42703 = undefined_column (pre-migration legacy DB)
    if (err?.code === '42703') return { ok: true };
    throw err;
  }
}

/**
 * Verify a bearer token against cryptographic signature AND authoritative
 * database state (revocation list, token_version, active status, live role,
 * paired device token hash, and store suspension status).
 */
async function verifyAccessToken(token, db = pool) {
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return { ok: false, status: 401, error: 'Invalid or expired token' };
  }

  // Pairing, Google signup, and agent confirmation tokens are never valid API access tokens
  if (
    payload.type === 'magida_pairing' ||
    payload.type === 'magida_google_signup' ||
    payload.type === 'magida_agent_confirm'
  ) {
    return { ok: false, status: 401, error: 'Invalid token type' };
  }

  // Device token path — verify active status AND token hash match
  if (payload.type === 'magida_device') {
    try {
      const devRes = await db.query(
        'SELECT status, store_id, device_token_hash FROM devices WHERE device_id = $1 AND store_id = $2',
        [payload.device_id, payload.store_id]
      );
      const dev = devRes.rows[0];
      if (!dev || dev.status === 'revoked') {
        return { ok: false, status: 403, error: 'Device has been revoked by store administrator' };
      }
      if (dev.status !== 'active') {
        return { ok: false, status: 403, error: 'Device access is not active' };
      }
      // Enforce token hash match whenever a real SHA-256 hash is stored, so
      // re-pairing a device immediately invalidates any previously issued token.
      if (dev.device_token_hash && /^[0-9a-f]{64}$/i.test(dev.device_token_hash)) {
        const presentedHash = hashToken(token);
        if (!timingSafeHexEquals(presentedHash, dev.device_token_hash)) {
          return { ok: false, status: 401, error: 'Device token has been superseded. Please re-pair.' };
        }
      }
      const storeCheck = await checkStoreActive(db, dev.store_id);
      if (!storeCheck.ok) return storeCheck;
      return {
        ok: true,
        device: payload,
        user: {
          type: 'magida_device',
          device_id: payload.device_id,
          store_id: dev.store_id,
          role: 'device',
        },
      };
    } catch (dbErr) {
      console.error('[auth] Device verification database error:', dbErr);
      return { ok: false, status: 500, error: 'Security verification failed' };
    }
  }

  // User token path — verify non-revoked jti, active user, and token_version
  if (!payload.id) {
    return { ok: false, status: 401, error: 'Invalid token payload' };
  }

  try {
    if (payload.jti) {
      const revoked = await db.query('SELECT 1 FROM revoked_tokens WHERE jti = $1 LIMIT 1', [payload.jti]);
      if (revoked.rows[0]) {
        return { ok: false, status: 401, error: 'Session has been signed out. Please sign in again.' };
      }
    }

    const userRes = await db.query(
      `SELECT id, store_id, role, name, email, active, max_discount_percent, avatar_url,
              google_sub,
              COALESCE(token_version, 1) AS token_version,
              password_hash, pin_hash, is_passwordless
       FROM users WHERE id = $1`,
      [payload.id]
    );
    const dbUser = userRes.rows[0];
    if (!dbUser || !dbUser.active) {
      return { ok: false, status: 401, error: 'Account is no longer active' };
    }

    // Every token this server issues carries `tv`. One without it predates
    // token versioning and is treated as version 1, so a logout-all, password
    // change or store claim revokes it like any other session instead of
    // leaving it valid until it expires.
    if (Number(payload.tv ?? 1) !== Number(dbUser.token_version)) {
      return { ok: false, status: 401, error: 'Session has been revoked. Please sign in again.' };
    }

    // Support multi-store switching for owners/managers via store_memberships.
    // A token targeting a store other than the user's home store is only valid
    // while an authoritative membership row grants access to that store.
    let activeStoreId = dbUser.store_id;
    let activeRole = dbUser.role;
    const requestedStoreId = payload.store_id ? Number(payload.store_id) : null;
    if (requestedStoreId && requestedStoreId !== Number(dbUser.store_id)) {
      if (dbUser.role === 'seller') {
        return { ok: false, status: 403, error: 'Access to this store is not permitted' };
      }
      try {
        const memRes = await db.query(
          'SELECT role FROM store_memberships WHERE user_id = $1 AND store_id = $2 LIMIT 1',
          [dbUser.id, requestedStoreId]
        );
        const membership = memRes.rows[0];
        if (!membership) {
          return { ok: false, status: 403, error: 'Access to this store has been revoked' };
        }
        activeStoreId = requestedStoreId;
        activeRole = membership.role;
      } catch (memErr) {
        if (memErr?.code === '42P01') {
          return { ok: false, status: 403, error: 'Access to this store is not permitted' };
        }
        throw memErr;
      }
    }

    const storeCheck = await checkStoreActive(db, activeStoreId);
    if (!storeCheck.ok) return storeCheck;

    // Hydrate req.user from authoritative DB state so role downgrades or
    // discount-limit changes take effect immediately on the next request.
    return {
      ok: true,
      device: null,
      user: {
        id: dbUser.id,
        store_id: activeStoreId,
        home_store_id: dbUser.store_id,
        role: activeRole,
        name: dbUser.name,
        email: dbUser.email,
        max_discount_percent: Number(dbUser.max_discount_percent ?? 0),
        avatar_url: dbUser.avatar_url || null,
        is_guest: Boolean(payload.is_guest),
        has_password: Boolean(dbUser.password_hash && !dbUser.is_passwordless),
        has_pin: Boolean(dbUser.pin_hash),
        has_google: Boolean(dbUser.google_sub),
        jti: payload.jti || null,
        tv: Number(dbUser.token_version),
        exp: payload.exp || null,
        device_id: payload.device_id || null,
        auth_method: payload.auth_method || null,
      },
    };
  } catch (dbErr) {
    console.error('[auth] User verification database error:', dbErr);
    return { ok: false, status: 500, error: 'Security verification failed' };
  }
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token) return res.status(401).json({ error: 'No token provided' });

  const result = await verifyAccessToken(token);
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }

  if (result.device) {
    req.device = result.device;
  }
  req.user = result.user;

  // Check device header if supplied (fail-closed if device was revoked)
  const deviceId = req.headers['x-device-id'] || result.user.device_id;
  if (deviceId) {
    try {
      const r = await pool.query('SELECT status FROM devices WHERE device_id = $1 AND store_id = $2', [
        String(deviceId),
        result.user.store_id,
      ]);
      if (r.rows[0] && r.rows[0].status === 'revoked') {
        return res.status(403).json({ error: 'Device has been revoked by store administrator' });
      }
    } catch (devErr) {
      console.error('[auth] Header device check error:', devErr);
      return res.status(500).json({ error: 'Security verification failed' });
    }
  }

  // Check Web/Mobile install_id header if supplied (fail-closed if blocked by platform owner)
  const installId = req.headers['x-install-id'];
  if (typeof installId === 'string' && installId.trim()) {
    try {
      const c = await pool.query('SELECT blocked, blocked_reason FROM client_sessions WHERE install_id = $1 LIMIT 1', [
        installId.trim().slice(0, 128),
      ]);
      if (c.rows[0] && c.rows[0].blocked === true) {
        return res.status(403).json({
          error: c.rows[0].blocked_reason || 'This device has been blocked by platform administrator',
          code: 'CLIENT_BLOCKED',
        });
      }
    } catch (clientErr) {
      // 42P01 = undefined_table (pre-migration legacy DB)
      if (clientErr?.code !== '42P01') {
        console.error('[auth] Install check error:', clientErr);
        return res.status(500).json({ error: 'Security verification failed' });
      }
    }
  }

  next();
}

/** Reject paired-device tokens on user-only endpoints so a till token cannot impersonate a staff member. */
function requireUserSession(req, res, next) {
  if (!req.user?.id || req.user?.type === 'magida_device') {
    return res.status(403).json({ error: 'Staff sign-in required for this action' });
  }
  next();
}

/** Admin only — user accounts, destructive catalog changes. */
function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

/** Admin or manager — day-to-day operational management (stock, reports, catalog). */
function requireManager(req, res, next) {
  if (req.user?.role !== 'admin' && req.user?.role !== 'manager') {
    return res.status(403).json({ error: 'Manager access required' });
  }
  next();
}

module.exports = {
  requireAuth,
  requireUserSession,
  requireAdmin,
  requireManager,
  checkStoreActive,
  verifyAccessToken,
  signUserToken,
  hashToken,
  timingSafeHexEquals,
  assertProductionSecrets,
  JWT_SECRET,
};
