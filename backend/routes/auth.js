const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const {
  requireAuth,
  requireAdmin,
  requireManager,
  checkStoreActive,
  verifyAccessToken,
  signUserToken,
  JWT_SECRET,
} = require('../middleware/auth');
const {
  loginRateLimiter,
  googleAuthRateLimiter,
  guestSessionRateLimiter,
  passwordChangeRateLimiter,
  sellerEntryRateLimiter,
} = require('../middleware/rateLimit');
const { wrapRouter, parsePositiveInt, isSafeImageUrl } = require('../middleware/asyncHandler');
const { retirePresetAccounts } = require('../lib/presetAccounts');
const { isStoreClaimed, GUEST_ADMIN_SQL } = require('../lib/storeClaim');
const { getPublicGoogleClientId, isGoogleAuthEnabled, verifyGoogleIdToken } = require('../lib/googleAuth');

const router = express.Router();

const STAFF_ROLES = ['manager', 'seller'];
const { pinProblem } = require('../lib/pinPolicy');
// Dummy bcrypt hash used to equalize response timing when an unknown email is submitted
const DUMMY_BCRYPT_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

function tokenPayload(user) {
  const isGuest = Boolean(
    user.is_guest === true ||
      user.email === 'guest@store.local' ||
      (user.email === 'admin@store.local' && user.name === 'Administrateur')
  );
  return {
    id: user.id,
    store_id: user.store_id,
    role: user.role,
    name: user.name,
    email: user.email,
    max_discount_percent: Number(user.max_discount_percent ?? 0),
    avatar_url: user.avatar_url || null,
    is_guest: isGuest,
    has_password: Boolean(
      user.password_hash &&
        !user.is_passwordless &&
        user.password_hash !== '$2a$10$VXdqxqYHSJlERCi2D6w7uOBMNpyntocmdNUia/L87KJxAcVkk.Xfa'
    ),
    has_pin: Boolean(user.pin_hash),
    has_google: Boolean(user.google_sub || user.has_google),
  };
}

const ALLOWED_CURRENCIES = new Set(['XAF', 'EUR', 'USD', 'GNF', 'CDF', 'NGN', 'GHS', 'XOF', 'KES']);

function sanitizeCurrency(value) {
  const code = String(value || 'XAF').trim().toUpperCase().slice(0, 10);
  return ALLOWED_CURRENCIES.has(code) ? code : code || 'XAF';
}

function signGoogleOnboardingToken(profile) {
  return jwt.sign(
    {
      type: 'magida_google_signup',
      sub: profile.sub,
      email: profile.email,
      name: profile.name,
      picture: profile.picture || null,
    },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '15m' }
  );
}

function verifyGoogleOnboardingToken(token) {
  if (typeof token !== 'string' || !token.trim()) return null;
  try {
    const payload = jwt.verify(token.trim(), JWT_SECRET, { algorithms: ['HS256'] });
    if (payload?.type !== 'magida_google_signup' || !payload.sub || !payload.email) return null;
    return {
      sub: String(payload.sub).slice(0, 128),
      email: String(payload.email).trim().toLowerCase(),
      name: String(payload.name || payload.email.split('@')[0] || 'Store Owner').trim().slice(0, 120),
      picture: typeof payload.picture === 'string' && /^https:\/\//i.test(payload.picture) ? payload.picture.slice(0, 512) : null,
    };
  } catch {
    return null;
  }
}

async function listUserStores(db, userId, activeStoreId) {
  const { rows } = await db.query(
    `SELECT s.id, s.name, s.address, s.phone, s.email, s.currency, s.receipt_footer,
            s.momo_number, s.om_number, s.logo_url, s.status, s.plan, m.role
     FROM store_memberships m
     JOIN stores s ON s.id = m.store_id
     WHERE m.user_id = $1
     ORDER BY (s.id = $2) DESC, lower(s.name) ASC, s.id ASC`,
    [userId, activeStoreId || 0]
  );
  return rows.map((row) => ({
    ...row,
    is_current: Number(row.id) === Number(activeStoreId),
  }));
}

async function ensureStoreMembership(db, userId, storeId, role) {
  if (role !== 'admin' && role !== 'manager') return;
  await db.query(
    `INSERT INTO store_memberships (user_id, store_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, store_id) DO UPDATE SET role = EXCLUDED.role`,
    [userId, storeId, role]
  );
}

async function areNewRegistrationsAllowed(db) {
  try {
    const res = await db.query("SELECT value FROM platform_config WHERE key = 'remote_config' LIMIT 1");
    const cfg = res.rows[0]?.value;
    if (cfg && cfg.allow_new_registrations === false) return false;
  } catch (err) {
    if (err?.code !== '42P01') throw err;
  }
  return true;
}

function isValidEmailFormat(email) {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (trimmed.length < 3 || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

async function isDeviceRevoked(db, deviceId, storeId) {
  const cleanId = typeof deviceId === 'string' ? deviceId.trim().slice(0, 128) : '';
  if (!cleanId || !storeId) return false;
  const r = await db.query(
    'SELECT status FROM devices WHERE device_id = $1 AND store_id = $2 LIMIT 1',
    [cleanId, storeId]
  );
  return Boolean(r.rows[0] && r.rows[0].status === 'revoked');
}

async function hasOtherStoreMembership(db, userId, currentStoreId) {
  try {
    const r = await db.query(
      'SELECT 1 FROM store_memberships WHERE user_id = $1 AND store_id <> $2 LIMIT 1',
      [userId, currentStoreId]
    );
    return Boolean(r.rows[0]);
  } catch (err) {
    if (err?.code === '42P01') return false;
    throw err;
  }
}

// POST /api/auth/guest-session — Seamless zero-friction entry for unclaimed stores only
router.post('/guest-session', guestSessionRateLimiter, async (req, res) => {
  try {
    // Ensure store 1 exists
    let storeRes = await pool.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url, setup_completed FROM stores ORDER BY id ASC LIMIT 1'
    );
    let store = storeRes.rows[0];
    if (!store) {
      await pool.query(
        "INSERT INTO stores (id, name, currency) VALUES (1, 'Supermarché', 'XAF') ON CONFLICT (id) DO NOTHING"
      );
      storeRes = await pool.query(
        'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url, setup_completed FROM stores ORDER BY id ASC LIMIT 1'
      );
      store = storeRes.rows[0];
    }

    // Security boundary: once a store has been claimed or configured with a real
    // administrator, unauthenticated guest-session minting MUST be rejected so an
    // anonymous caller cannot escalate to store admin.
    if (await isStoreClaimed(pool, store)) {
      return res.status(403).json({
        error: 'This store has already been claimed. Please sign in with your administrator credentials.',
      });
    }

    // Find or create the dedicated unclaimed guest admin (never attach to a preset row)
    let adminRes = await pool.query(
      `SELECT * FROM users
       WHERE store_id = $1 AND role = 'admin' AND active = true AND NOT is_preset
       ORDER BY id ASC LIMIT 1`,
      [store.id]
    );
    let user = adminRes.rows[0];
    if (!user) {
      // Passwordless by construction: a hash of random bytes keeps the NOT NULL
      // column satisfied without shipping every fresh install a guessable owner
      // password. Guest admins are reached through guest mode, not /auth/login.
      const hash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
      // Emails are unique across every store, so the conflict arm may only ever
      // revive this store's own placeholder. Without the WHERE it moved whichever
      // account held the address, from any store, into this one and handed an
      // anonymous caller a session for it.
      const insert = await pool.query(
        `INSERT INTO users (store_id, name, email, password_hash, role, max_discount_percent, is_passwordless, is_preset)
         VALUES ($1, 'Administrateur', 'admin@store.local', $2, 'admin', 100, true, false)
         ON CONFLICT (email) DO UPDATE SET
           active = true
         WHERE users.store_id = EXCLUDED.store_id
           AND users.role = 'admin'
           AND users.name = 'Administrateur'
           AND users.is_passwordless
           AND users.pin_hash IS NULL
         RETURNING *`,
        [store.id, hash]
      );
      user = insert.rows[0];
      if (!user) {
        return res.status(409).json({
          error: 'Guest mode is not available for this store. Please sign in with your administrator credentials.',
        });
      }
    }

    const payload = tokenPayload({ ...user, is_guest: true });
    const token = signUserToken(payload, { tokenVersion: user.token_version, expiresIn: '30d' });

    const publicStore = { ...store };
    delete publicStore.setup_completed;
    res.json({ token, user: payload, store: publicStore });
  } catch (err) {
    console.error('Guest session creation error:', err);
    res.status(500).json({ error: 'Server error initializing guest session' });
  }
});

// POST /api/auth/claim-admin — Set/Update admin profile, optional password, and optional PIN from Settings
router.post('/claim-admin', requireAuth, requireAdmin, passwordChangeRateLimiter, async (req, res) => {
  const client = await pool.connect();
  try {
    const { name, email, password, pin } = req.body;
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Administrator name is required' });
    }

    const adminName = String(name).trim().slice(0, 120);
    const hasEmailInput = email !== undefined && email !== null && String(email).trim().length > 0;
    const adminEmail = hasEmailInput
      ? String(email).trim().toLowerCase()
      : String(req.user.email || 'admin@store.local').trim().toLowerCase();
    if (hasEmailInput && !isValidEmailFormat(adminEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }

    let passwordHash = null;
    let settingPassword = false;
    if (password !== undefined && password !== null) {
      const passStr = String(password).trim();
      if (passStr.length > 0) {
        if (passStr.length < 6) {
          return res.status(400).json({ error: 'Password must be at least 6 characters' });
        }
        passwordHash = await bcrypt.hash(passStr, 10);
        settingPassword = true;
      }
    }

    let pinHash = null;
    const updatingPin = pin !== undefined;
    if (updatingPin && pin !== null && String(pin).trim().length > 0) {
      const pinStr = String(pin).trim();
      const pinIssue = pinProblem(pinStr);
      if (pinIssue) {
        return res.status(400).json({ error: pinIssue });
      }
      pinHash = await bcrypt.hash(pinStr, 10);
    }

    await client.query('BEGIN');

    // Check if email is taken by another user in the system
    const check = await client.query(
      'SELECT id FROM users WHERE lower(email) = lower($1) AND id <> $2',
      [adminEmail, req.user.id]
    );
    if (check.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This email is already in use by another account' });
    }

    // Preserve existing password state when no new password is sent; never mark
    // a claimed owner as `is_preset`; rotate token_version to revoke prior guest tokens.
    const { rows } = await client.query(
      `UPDATE users SET
         name = $1,
         email = $2,
         password_hash = CASE WHEN $3::boolean THEN $4 ELSE password_hash END,
         is_passwordless = CASE WHEN $3::boolean THEN false ELSE is_passwordless END,
         pin_hash = CASE WHEN $5::boolean THEN $6 ELSE pin_hash END,
         pin_set_at = CASE WHEN $5::boolean THEN (CASE WHEN $6::text IS NULL THEN NULL ELSE now() END) ELSE pin_set_at END,
         failed_pin_attempts = CASE WHEN $5::boolean THEN 0 ELSE failed_pin_attempts END,
         pin_locked_until = CASE WHEN $5::boolean THEN NULL ELSE pin_locked_until END,
         is_preset = false,
         token_version = COALESCE(token_version, 1) + 1
       WHERE id = $7 AND store_id = $8
       RETURNING *`,
      [
        adminName,
        adminEmail,
        settingPassword,
        passwordHash,
        updatingPin,
        pinHash,
        req.user.id,
        req.user.store_id,
      ]
    );

    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'User not found' });
    }

    // Mark the store as claimed so unauthenticated guest-session minting is closed.
    await client.query('UPDATE stores SET setup_completed = true WHERE id = $1', [req.user.store_id]);
    await ensureStoreMembership(client, req.user.id, req.user.store_id, 'admin');

    // The store now has an owner who can sign in, so the built-in accounts with
    // published credentials stop working here and now, not at the next restart.
    await retirePresetAccounts(client, req.user.store_id);

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details)
       VALUES ($1, $2, 'admin_account_claimed', $3)`,
      [
        req.user.store_id,
        req.user.id,
        JSON.stringify({ email: adminEmail, has_password: settingPassword, has_pin: Boolean(rows[0].pin_hash) }),
      ]
    );

    await client.query('COMMIT');

    const updatedUser = rows[0];
    const payload = tokenPayload({ ...updatedUser, is_guest: false });
    const token = signUserToken(payload, { tokenVersion: updatedUser.token_version, expiresIn: '30d' });

    const storeRes = await client.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
      [req.user.store_id]
    );

    res.json({ ok: true, token, user: payload, store: storeRes.rows[0] || null });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') {
      return res.status(409).json({ error: 'This email is already in use by another account' });
    }
    console.error('Claim admin error:', err);
    res.status(500).json({ error: 'Server error updating admin account' });
  } finally {
    client.release();
  }
});

// POST /api/auth/login
router.post('/login', loginRateLimiter, async (req, res) => {
  try {
    const { email, password, device_id } = req.body;
    if (!email || !password || typeof password !== 'string') {
      return res.status(400).json({ error: 'Email and password required' });
    }

    const { rows } = await pool.query(
      'SELECT * FROM users WHERE lower(email) = lower($1) AND active = true',
      [String(email).trim()]
    );
    const user = rows[0];
    if (!user || user.is_passwordless) {
      // Equalize response timing to prevent email enumeration
      await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid email or password' });

    const storeCheck = await checkStoreActive(pool, user.store_id);
    if (!storeCheck.ok) {
      return res.status(storeCheck.status).json({ error: storeCheck.error });
    }

    const cleanDeviceId = typeof device_id === 'string' && device_id.trim()
      ? device_id.trim().slice(0, 128)
      : typeof req.headers['x-device-id'] === 'string' && req.headers['x-device-id'].trim()
      ? req.headers['x-device-id'].trim().slice(0, 128)
      : null;

    if (cleanDeviceId && (await isDeviceRevoked(pool, cleanDeviceId, user.store_id))) {
      return res.status(403).json({ error: 'Device has been revoked by store administrator' });
    }

    pool
      .query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id])
      .catch((err) => console.error('last_login_at update failed:', err));

    if (cleanDeviceId) {
      pool
        .query('UPDATE devices SET last_seen_at = now() WHERE device_id = $1 AND store_id = $2', [
          cleanDeviceId,
          user.store_id,
        ])
        .catch(() => {});
    }

    const payload = tokenPayload(user);
    const token = signUserToken(payload, {
      tokenVersion: user.token_version,
      expiresIn: '30d',
      deviceId: cleanDeviceId,
      authMethod: 'password',
    });

    const store = await pool.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
      [user.store_id]
    );

    const stores = user.role === 'seller' ? [] : await listUserStores(pool, user.id, user.store_id).catch(() => []);
    res.json({ token, user: payload, store: store.rows[0] || null, stores });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/auth/pin-login — Fast PIN authentication for cashiers and managers
router.post('/pin-login', loginRateLimiter, async (req, res) => {
  try {
    const { user_id, email, pin, device_id } = req.body;
    if (!pin || (!user_id && !email)) {
      return res.status(400).json({ error: 'User and PIN are required' });
    }

    let user;
    if (user_id !== undefined && user_id !== null && user_id !== '') {
      const parsedUserId = parsePositiveInt(user_id);
      if (!parsedUserId) {
        return res.status(400).json({ error: 'Invalid user identifier' });
      }
      const { rows } = await pool.query('SELECT * FROM users WHERE id = $1 AND active = true', [parsedUserId]);
      user = rows[0];
    } else if (email) {
      const { rows } = await pool.query('SELECT * FROM users WHERE lower(email) = lower($1) AND active = true', [
        String(email).trim(),
      ]);
      user = rows[0];
    }

    if (!user) {
      await bcrypt.compare(String(pin), DUMMY_BCRYPT_HASH);
      return res.status(401).json({ error: 'User not found or inactive' });
    }

    if (!user.pin_hash) {
      return res.status(401).json({ error: 'PIN not configured for this user. Please sign in with password.' });
    }

    if (user.pin_locked_until && new Date(user.pin_locked_until).getTime() > Date.now()) {
      const waitSeconds = Math.ceil((new Date(user.pin_locked_until).getTime() - Date.now()) / 1000);
      return res.status(429).json({
        error: `Account temporarily locked due to failed PIN attempts. Try again in ${waitSeconds}s or sign in with password.`,
        retryAfterSeconds: waitSeconds,
      });
    }

    const valid = await bcrypt.compare(String(pin), user.pin_hash);
    if (!valid) {
      // Atomic increment prevents concurrent brute-force requests from bypassing the 5-attempt cap
      const failUpdate = await pool.query(
        `UPDATE users
         SET failed_pin_attempts = CASE WHEN failed_pin_attempts + 1 >= 5 THEN 0 ELSE failed_pin_attempts + 1 END,
             pin_locked_until = CASE WHEN failed_pin_attempts + 1 >= 5 THEN now() + interval '5 minutes' ELSE pin_locked_until END
         WHERE id = $1
         RETURNING failed_pin_attempts, pin_locked_until`,
        [user.id]
      );
      const updated = failUpdate.rows[0];
      if (updated?.pin_locked_until && new Date(updated.pin_locked_until).getTime() > Date.now()) {
        return res.status(429).json({
          error: 'Account locked for 5 minutes after 5 incorrect PIN attempts. Use password to sign in.',
          retryAfterSeconds: 300,
        });
      }
      const remaining = Math.max(1, 5 - Number(updated?.failed_pin_attempts || 1));
      return res.status(401).json({
        error: `Incorrect PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before temporary lockout.`,
      });
    }

    const storeCheck = await checkStoreActive(pool, user.store_id);
    if (!storeCheck.ok) {
      return res.status(storeCheck.status).json({ error: storeCheck.error });
    }

    const cleanDeviceId = typeof device_id === 'string' && device_id.trim()
      ? device_id.trim().slice(0, 128)
      : typeof req.headers['x-device-id'] === 'string' && req.headers['x-device-id'].trim()
      ? req.headers['x-device-id'].trim().slice(0, 128)
      : null;

    if (cleanDeviceId && (await isDeviceRevoked(pool, cleanDeviceId, user.store_id))) {
      return res.status(403).json({ error: 'Device has been revoked by store administrator' });
    }

    pool
      .query('UPDATE users SET failed_pin_attempts = 0, pin_locked_until = NULL, last_login_at = now() WHERE id = $1', [
        user.id,
      ])
      .catch((err) => console.error('last_login_at update failed:', err));

    if (cleanDeviceId) {
      pool
        .query('UPDATE devices SET last_seen_at = now() WHERE device_id = $1 AND store_id = $2', [
          cleanDeviceId,
          user.store_id,
        ])
        .catch(() => {});
    }

    const payload = tokenPayload(user);
    const token = signUserToken(payload, {
      tokenVersion: user.token_version,
      expiresIn: '30d',
      deviceId: cleanDeviceId,
      authMethod: 'pin',
    });

    const store = await pool.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
      [user.store_id]
    );

    const stores = user.role === 'seller' ? [] : await listUserStores(pool, user.id, user.store_id).catch(() => []);
    res.json({ token, user: payload, store: store.rows[0] || null, stores });
  } catch (err) {
    console.error('PIN Login error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/auth/seller-session — open the till for a cashier who picked their profile
//
// The authentication model deliberately puts no credential in front of this: a
// cashier's identity is "the person standing at this till", and the protection
// is what the resulting session can reach, not how hard it was to obtain.
//
// So the guards are about blast radius, not proof of identity:
//   - sellers only. A manager or admin id here is refused outright, which is
//     what stops this being a free escalation to the hub.
//   - the shop can switch it off (stores.allow_open_seller_entry) and go back
//     to PIN entry for cashiers.
//   - rate limited per IP, so the endpoint cannot be swept for seller tokens.
//   - written to audit_logs, because an unauthenticated entry point that leaves
//     no trace is one nobody can reason about after the fact.
//   - the token is scoped to the seller's own role and 12 hours, not the 30 days
//     a password login gets. A shift, not a month.
router.post('/seller-session', sellerEntryRateLimiter, async (req, res) => {
  try {
    const { user_id, device_id } = req.body;
    const parsedUserId = parsePositiveInt(user_id);
    if (!parsedUserId) return res.status(400).json({ error: 'Cashier is required' });

    // Scope cashier lookup to the verified caller's store when authenticated
    // (paired device or active session), or the Hub's primary store on local LAN.
    let scopedStoreId = null;
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const verified = await verifyAccessToken(authHeader.slice(7).trim());
      if (!verified.ok) {
        return res.status(403).json({ error: verified.error || 'Device or session access revoked' });
      }
      scopedStoreId = verified.user.store_id;
    } else {
      const primaryStore = await pool.query('SELECT id FROM stores ORDER BY id ASC LIMIT 1');
      scopedStoreId = primaryStore.rows[0]?.id ?? null;
    }

    const { rows } = await pool.query(
      "SELECT * FROM users WHERE id = $1 AND active = true AND role = 'seller' AND NOT is_preset AND ($2::int IS NULL OR store_id = $2::int)",
      [parsedUserId, scopedStoreId]
    );
    const user = rows[0];
    if (!user) {
      // 403, not 404, and deliberately so. An older hub that predates this route
      // answers 404 from the catch-all, and the app treats that as "this hub
      // cannot do seller sessions" and opens the till locally instead. If a
      // deleted cashier also produced a 404, the app could not tell the two
      // apart and would silently sign in someone the owner had just removed.
      // Reserving 404 for "no such route" keeps that distinction sound.
      return res.status(403).json({ error: 'Cashier not found or no longer active' });
    }

    const storeCheck = await checkStoreActive(pool, user.store_id);
    if (!storeCheck.ok) {
      return res.status(storeCheck.status).json({ error: storeCheck.error });
    }

    const cleanDeviceId = typeof device_id === 'string' && device_id.trim()
      ? device_id.trim().slice(0, 128)
      : typeof req.headers['x-device-id'] === 'string' && req.headers['x-device-id'].trim()
      ? req.headers['x-device-id'].trim().slice(0, 128)
      : null;

    if (cleanDeviceId && (await isDeviceRevoked(pool, cleanDeviceId, user.store_id))) {
      return res.status(403).json({ error: 'Device has been revoked by store administrator' });
    }

    const storeRes = await pool.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url, allow_open_seller_entry FROM stores WHERE id = $1',
      [user.store_id]
    );
    const store = storeRes.rows[0];
    if (store && store.allow_open_seller_entry === false) {
      return res.status(403).json({ error: 'This store requires a PIN for cashier sign-in.' });
    }

    if (cleanDeviceId) {
      pool
        .query('UPDATE devices SET last_seen_at = now() WHERE device_id = $1 AND store_id = $2', [
          cleanDeviceId,
          user.store_id,
        ])
        .catch(() => {});
    }
    pool
      .query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id])
      .catch((err) => console.error('last_login_at update failed:', err));

    pool
      .query(
        "INSERT INTO audit_logs (store_id, user_id, device_id, action, details) VALUES ($1, $2, $3, 'seller_session_opened', $4)",
        [user.store_id, user.id, cleanDeviceId, JSON.stringify({ ip: req.ip || null })]
      )
      .catch((err) => console.error('audit log write failed:', err));

    const payload = { ...tokenPayload(user), is_guest: false };
    const token = signUserToken(payload, {
      tokenVersion: user.token_version,
      expiresIn: '12h',
      deviceId: cleanDeviceId,
      authMethod: 'seller_session',
    });

    if (store) delete store.allow_open_seller_entry;
    res.json({ token, user: payload, store: store || null });
  } catch (err) {
    console.error('Seller session error:', err);
    res.status(500).json({ error: 'Server error opening the till' });
  }
});

// POST /api/auth/logout — Server-side session revocation for the current bearer token
router.post('/logout', requireAuth, async (req, res) => {
  if (req.user?.jti) {
    const expiresAt = req.user.exp
      ? new Date(req.user.exp * 1000)
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await pool.query(
      `INSERT INTO revoked_tokens (jti, user_id, expires_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (jti) DO NOTHING`,
      [req.user.jti, req.user.id || null, expiresAt]
    );
    // Prune already-expired revocation rows asynchronously
    pool.query('DELETE FROM revoked_tokens WHERE expires_at < now()').catch(() => {});
  }

  if (req.user?.id && req.user?.store_id) {
    pool
      .query(
        "INSERT INTO audit_logs (store_id, user_id, device_id, action, details) VALUES ($1, $2, $3, 'user_logout', $4)",
        [req.user.store_id, req.user.id, req.headers['x-device-id'] || null, JSON.stringify({ jti: req.user.jti || null })]
      )
      .catch(() => {});
  }
  // Opportunistically prune already-expired revocation rows
  pool.query('DELETE FROM revoked_tokens WHERE expires_at < now()').catch(() => {});

  res.json({ ok: true });
});

// POST /api/auth/logout-all — Revoke EVERY active session for the signed-in user across all devices
router.post('/logout-all', requireAuth, async (req, res) => {
  if (!req.user?.id) {
    return res.status(400).json({ error: 'User session required' });
  }
  await pool.query(
    'UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = $1',
    [req.user.id]
  );
  pool
    .query(
      "INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'logout_all_sessions', $3)",
      [req.user.store_id, req.user.id, JSON.stringify({ ip: req.ip || null })]
    )
    .catch(() => {});

  res.json({ ok: true });
});

// POST /api/auth/refresh — Rotate a valid user token with live DB permissions
router.post('/refresh', requireAuth, async (req, res) => {
  if (!req.user?.id) {
    return res.status(401).json({ error: 'User session required' });
  }
  const { rows } = await pool.query(
    `SELECT id, store_id, name, email, role, active, max_discount_percent, avatar_url, google_sub,
            pin_hash, password_hash, is_passwordless, COALESCE(token_version, 1) AS token_version
     FROM users WHERE id = $1`,
    [req.user.id]
  );
  if (!rows[0] || !rows[0].active) {
    return res.status(401).json({ error: 'Account is no longer active' });
  }

  // Revoke the previous jti so rotated tokens cannot be replayed
  if (req.user.jti) {
    const prevExp = req.user.exp ? new Date(req.user.exp * 1000) : new Date(Date.now() + 86400_000);
    await pool.query(
      'INSERT INTO revoked_tokens (jti, user_id, expires_at) VALUES ($1, $2, $3) ON CONFLICT (jti) DO NOTHING',
      [req.user.jti, req.user.id, prevExp]
    );
  }

  const user = rows[0];
  const activeStoreId = req.user.store_id || user.store_id;
  const activeRole = req.user.role || user.role;
  const payload = tokenPayload({ ...user, store_id: activeStoreId, role: activeRole, is_guest: req.user.is_guest });
  const expiresIn = activeRole === 'seller' ? '12h' : '30d';
  const token = signUserToken(payload, {
    tokenVersion: user.token_version,
    expiresIn,
    deviceId: req.user.device_id,
    authMethod: req.user.auth_method,
  });

  const store = await pool.query(
    'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
    [activeStoreId]
  );

  res.json({ token, user: payload, store: store.rows[0] || null });
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res) => {
  if (!req.user?.id) {
    return res.status(401).json({ error: 'User session required' });
  }
  const { rows } = await pool.query(
    'SELECT id, store_id, name, email, role, active, max_discount_percent, avatar_url, google_sub, pin_hash, password_hash, is_passwordless FROM users WHERE id = $1',
    [req.user.id]
  );
  if (!rows[0] || !rows[0].active) return res.status(401).json({ error: 'Account is no longer active' });
  const activeStoreId = req.user.store_id || rows[0].store_id;
  const activeRole = req.user.role || rows[0].role;
  const store = await pool.query(
    'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
    [activeStoreId]
  );
  res.json({
    user: tokenPayload({ ...rows[0], store_id: activeStoreId, role: activeRole, is_guest: req.user.is_guest }),
    store: store.rows[0] || null,
  });
});

// ---- Staff accounts (sellers + managers) ----

// GET /api/auth/sellers — staff list with 30-day performance for the activity view
router.get('/sellers', requireAuth, requireAdmin, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.email, u.role, u.active, u.created_at,
            u.max_discount_percent, u.last_login_at, u.is_preset,
            (u.pin_hash IS NOT NULL) AS has_pin,
            COALESCE(perf.sales_count, 0)  AS sales_count_30d,
            COALESCE(perf.revenue, 0)      AS revenue_30d,
            perf.last_sale_at
     FROM users u
     LEFT JOIN (
       SELECT seller_id, COUNT(*) AS sales_count, SUM(total) AS revenue, MAX(created_at) AS last_sale_at
       FROM sales
       WHERE store_id = $1 AND created_at >= now() - interval '30 days'
       GROUP BY seller_id
     ) perf ON perf.seller_id = u.id
     WHERE u.store_id = $1 AND u.role <> 'admin'
     ORDER BY u.active DESC, u.created_at DESC`,
    [req.user.store_id]
  );
  res.json(rows);
});

// POST /api/auth/sellers — create a seller or manager
router.post('/sellers', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { name, email, password, role, max_discount_percent, pin } = req.body;
    if (!name || !String(name).trim() || !email || !password) {
      return res.status(400).json({ error: 'Name, email and password required' });
    }
    const cleanEmail = String(email).toLowerCase().trim();
    if (!isValidEmailFormat(cleanEmail)) {
      return res.status(400).json({ error: 'Valid email address is required' });
    }
    const passStr = String(password);
    if (passStr.trim().length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    if (pin !== undefined && pin !== null && String(pin).trim() !== '') {
      const pinIssue = pinProblem(pin);
      if (pinIssue) {
        return res.status(400).json({ error: pinIssue });
      }
    }

    const staffRole = STAFF_ROLES.includes(role) ? role : 'seller';
    const discount = Math.min(100, Math.max(0, Number(max_discount_percent) || 0));

    const hash = await bcrypt.hash(passStr, 10);
    const pinHash = pin && String(pin).trim() ? await bcrypt.hash(String(pin).trim(), 10) : null;

    const { rows } = await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, pin_hash, pin_set_at, role, max_discount_percent, is_preset)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::text IS NULL THEN NULL ELSE now() END, $6, $7, false)
       RETURNING id, name, email, role, active, created_at, max_discount_percent, (pin_hash IS NOT NULL) AS has_pin`,
      [req.user.store_id, String(name).trim().slice(0, 120), cleanEmail, hash, pinHash, staffRole, discount]
    );
    if (staffRole === 'manager') {
      await ensureStoreMembership(pool, rows[0].id, req.user.store_id, 'manager');
    }
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email already in use' });
    console.error('Create staff error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PATCH /api/auth/sellers/:id — activate/deactivate, change role or discount limit
router.patch('/sellers/:id', requireAuth, requireAdmin, async (req, res) => {
  const sellerId = parsePositiveInt(req.params.id);
  if (!sellerId) return res.status(400).json({ error: 'Invalid staff member ID' });

  const { active, role, max_discount_percent, name, pin } = req.body;
  if (role !== undefined && !STAFF_ROLES.includes(role)) {
    return res.status(400).json({ error: 'Role must be manager or seller' });
  }
  const discount =
    max_discount_percent === undefined ? null : Math.min(100, Math.max(0, Number(max_discount_percent) || 0));

  let pinHash = undefined;
  const touchesGlobalAccount = pin !== undefined || active === false || role === 'seller';
  if (touchesGlobalAccount && (await hasOtherStoreMembership(pool, sellerId, req.user.store_id))) {
    return res.status(403).json({
      error: 'Cannot deactivate, demote, or change credentials for a user who belongs to multiple stores',
    });
  }
  if (pin !== undefined) {
    if (pin !== null && String(pin).trim() !== '') {
      const pinIssue = pinProblem(pin);
      if (pinIssue) {
        return res.status(400).json({ error: pinIssue });
      }
      pinHash = await bcrypt.hash(String(pin).trim(), 10);
    } else {
      pinHash = null;
    }
  }

  // Rotate token_version whenever account is deactivated, role changes, or PIN changes
  const shouldRotateSession = active === false || role !== undefined || pin !== undefined;

  const { rows } = await pool.query(
    `UPDATE users SET
       active = COALESCE($1, active),
       role = COALESCE($2, role),
       max_discount_percent = COALESCE($3, max_discount_percent),
       name = COALESCE($4, name),
       pin_hash = CASE WHEN $5::boolean THEN $6 ELSE pin_hash END,
       pin_set_at = CASE WHEN $5::boolean THEN (CASE WHEN $6::text IS NULL THEN NULL ELSE now() END) ELSE pin_set_at END,
       failed_pin_attempts = CASE WHEN $5::boolean THEN 0 ELSE failed_pin_attempts END,
       pin_locked_until = CASE WHEN $5::boolean THEN NULL ELSE pin_locked_until END,
       token_version = CASE WHEN $7::boolean THEN COALESCE(token_version, 1) + 1 ELSE token_version END,
       -- Once the owner edits a built-in account it is theirs: it shows in the
       -- staff picker and is never treated as a preset again.
       is_preset = false
     WHERE id = $8 AND store_id = $9 AND role <> 'admin'
     RETURNING id, name, email, role, active, max_discount_percent, (pin_hash IS NOT NULL) AS has_pin`,
    [
      active ?? null,
      role ?? null,
      discount,
      name ? String(name).trim().slice(0, 120) : null,
      pin !== undefined,
      pinHash ?? null,
      shouldRotateSession,
      sellerId,
      req.user.store_id,
    ]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });
  if (rows[0].active && rows[0].role === 'manager') {
    await ensureStoreMembership(pool, rows[0].id, req.user.store_id, 'manager');
  } else if (!rows[0].active || rows[0].role === 'seller') {
    await pool.query('DELETE FROM store_memberships WHERE user_id = $1 AND store_id = $2', [
      rows[0].id,
      req.user.store_id,
    ]);
  }
  res.json(rows[0]);
});

// POST /api/auth/sellers/:id/pin — admin sets a staff member's PIN
router.post('/sellers/:id/pin', requireAuth, requireAdmin, async (req, res) => {
  const sellerId = parsePositiveInt(req.params.id);
  if (!sellerId) return res.status(400).json({ error: 'Invalid staff member ID' });

  if (await hasOtherStoreMembership(pool, sellerId, req.user.store_id)) {
    return res.status(403).json({ error: 'Cannot reset PIN for a user who belongs to multiple stores' });
  }

  const { pin } = req.body;
  let pinHash = null;
  if (pin !== null && pin !== undefined && String(pin).trim() !== '') {
    const pinStr = String(pin).trim();
    const pinIssue = pinProblem(pinStr);
    if (pinIssue) {
      return res.status(400).json({ error: pinIssue });
    }
    pinHash = await bcrypt.hash(pinStr, 10);
  }

  const { rows } = await pool.query(
    `UPDATE users SET
       pin_hash = $1,
       pin_set_at = CASE WHEN $1::text IS NULL THEN NULL ELSE now() END,
       failed_pin_attempts = 0,
       pin_locked_until = NULL,
       token_version = COALESCE(token_version, 1) + 1,
       is_preset = false
     WHERE id = $2 AND store_id = $3 AND role <> 'admin'
     RETURNING id, name, email, (pin_hash IS NOT NULL) AS has_pin`,
    [pinHash, sellerId, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });
  res.json({ ok: true, user: rows[0] });
});

// POST /api/auth/pin — any signed-in user sets or updates their own PIN
router.post('/pin', requireAuth, passwordChangeRateLimiter, async (req, res) => {
  if (!req.user?.id) return res.status(401).json({ error: 'User session required' });
  if (req.user.auth_method === 'seller_session') {
    return res.status(403).json({ error: 'Sign in with your PIN or password, or ask an administrator to change your PIN.' });
  }

  const { pin, current_pin, current_password } = req.body || {};
  let pinHash = null;
  if (pin !== null && pin !== undefined && String(pin).trim() !== '') {
    const pinStr = String(pin).trim();
    const pinIssue = pinProblem(pinStr);
    if (pinIssue) {
      return res.status(400).json({ error: pinIssue });
    }
    pinHash = await bcrypt.hash(pinStr, 10);
  }

  const currentUserRes = await pool.query('SELECT pin_hash, password_hash, is_passwordless FROM users WHERE id = $1', [
    req.user.id,
  ]);
  const existingUser = currentUserRes.rows[0];
  if (!existingUser) return res.status(404).json({ error: 'User not found' });

  if (existingUser.pin_hash && current_pin !== undefined && current_pin !== null && String(current_pin).trim() !== '') {
    const ok = await bcrypt.compare(String(current_pin).trim(), existingUser.pin_hash);
    if (!ok) return res.status(401).json({ error: 'Current PIN is incorrect' });
  } else if (
    existingUser.password_hash &&
    !existingUser.is_passwordless &&
    current_password !== undefined &&
    current_password !== null &&
    String(current_password) !== ''
  ) {
    const ok = await bcrypt.compare(String(current_password), existingUser.password_hash);
    if (!ok) return res.status(401).json({ error: 'Current password is incorrect' });
  } else if (existingUser.pin_hash && !req.user.is_guest && req.user.role === 'seller') {
    return res.status(400).json({ error: 'Current PIN is required to change your PIN' });
  }

  const { rows } = await pool.query(
    `UPDATE users SET
       pin_hash = $1,
       pin_set_at = CASE WHEN $1::text IS NULL THEN NULL ELSE now() END,
       failed_pin_attempts = 0,
       pin_locked_until = NULL,
       token_version = COALESCE(token_version, 1) + 1,
       is_preset = false
     WHERE id = $2
     RETURNING *`,
    [pinHash, req.user.id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });

  const updated = rows[0];
  if (req.user.role === 'admin' && pinHash) {
    await retirePresetAccounts(pool, req.user.store_id);
  }
  const activeStoreId = req.user.store_id || updated.store_id;
  const activeRole = req.user.role || updated.role;
  const payload = tokenPayload({ ...updated, store_id: activeStoreId, role: activeRole, is_guest: req.user.is_guest });
  const expiresIn = activeRole === 'seller' ? '12h' : '30d';
  const token = signUserToken(payload, {
    tokenVersion: updated.token_version,
    expiresIn,
    deviceId: req.user.device_id,
    authMethod: req.user.auth_method,
  });

  res.json({ ok: true, token, user: payload });
});

// POST /api/auth/sellers/:id/password — admin resets a staff password
router.post('/sellers/:id/password', requireAuth, requireAdmin, async (req, res) => {
  const sellerId = parsePositiveInt(req.params.id);
  if (!sellerId) return res.status(400).json({ error: 'Invalid staff member ID' });

  if (await hasOtherStoreMembership(pool, sellerId, req.user.store_id)) {
    return res.status(403).json({ error: 'Cannot reset password for a user who belongs to multiple stores' });
  }

  const { password } = req.body;
  if (!password || String(password).trim().length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }
  const hash = await bcrypt.hash(String(password), 10);
  const { rows } = await pool.query(
    `UPDATE users SET
       password_hash = $1,
       is_passwordless = false,
       token_version = COALESCE(token_version, 1) + 1,
       is_preset = false
     WHERE id = $2 AND store_id = $3 AND role <> 'admin'
     RETURNING id, name, email`,
    [hash, sellerId, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });
  res.json({ ok: true, user: rows[0] });
});

// POST /api/auth/password — any signed-in user changes or sets their own password
router.post('/password', requireAuth, passwordChangeRateLimiter, async (req, res) => {
  if (!req.user?.id) return res.status(401).json({ error: 'User session required' });
  if (req.user.auth_method === 'seller_session') {
    return res.status(403).json({ error: 'Sign in with your PIN or password, or ask an administrator to change your password.' });
  }

  const { current_password, new_password } = req.body;
  if (!new_password || String(new_password).trim().length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }
  const { rows } = await pool.query(
    'SELECT * FROM users WHERE id = $1',
    [req.user.id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });
  const user = rows[0];

  // If user already has a customized password set, verify current_password
  const hasExistingPassword = Boolean(user.password_hash && !user.is_passwordless);
  if (hasExistingPassword) {
    if (!current_password) {
      return res.status(400).json({ error: 'Current password is required' });
    }
    const valid = await bcrypt.compare(String(current_password), user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Current password is incorrect' });
  }

  const hash = await bcrypt.hash(String(new_password), 10);
  const updatedRes = await pool.query(
    `UPDATE users SET
       password_hash = $1,
       is_passwordless = false,
       token_version = COALESCE(token_version, 1) + 1,
       is_preset = false
     WHERE id = $2
     RETURNING *`,
    [hash, req.user.id]
  );
  const updated = updatedRes.rows[0];
  if (!updated) return res.status(404).json({ error: 'User not found' });
  if (req.user.role === 'admin') {
    await retirePresetAccounts(pool, req.user.store_id);
  }
  const activeStoreId = req.user.store_id || updated.store_id;
  const activeRole = req.user.role || updated.role;
  const payload = tokenPayload({ ...updated, store_id: activeStoreId, role: activeRole, is_guest: req.user.is_guest });
  const expiresIn = activeRole === 'seller' ? '12h' : '30d';
  const token = signUserToken(payload, {
    tokenVersion: updated.token_version,
    expiresIn,
    deviceId: req.user.device_id,
    authMethod: 'password',
  });

  res.json({ ok: true, token, user: payload });
});

// POST /api/auth/avatar — any user updates their profile picture
router.post('/avatar', requireAuth, async (req, res) => {
  if (!req.user?.id) return res.status(401).json({ error: 'User session required' });
  const { avatar_url } = req.body;
  if (!isSafeImageUrl(avatar_url)) {
    return res.status(400).json({ error: 'Invalid avatar image format or size' });
  }
  const { rows } = await pool.query(
    'UPDATE users SET avatar_url = $1 WHERE id = $2 RETURNING id, name, email, avatar_url',
    [avatar_url ? String(avatar_url).trim() : null, req.user.id]
  );
  res.json({ ok: true, user: rows[0] });
});

// ---- Store profile (drives the receipt header) ----

// PUT /api/auth/store
router.put('/store', requireAuth, requireAdmin, async (req, res) => {
  const { name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url } = req.body;

  if (logo_url !== undefined && !isSafeImageUrl(logo_url)) {
    return res.status(400).json({ error: 'Invalid store logo format or size' });
  }

  const hasName = name !== undefined;
  const hasAddress = address !== undefined;
  const hasPhone = phone !== undefined;
  const hasEmail = email !== undefined;
  const hasCurrency = currency !== undefined;
  const hasFooter = receipt_footer !== undefined;
  const hasMomo = momo_number !== undefined;
  const hasOm = om_number !== undefined;
  const hasLogo = logo_url !== undefined;

  const { rows } = await pool.query(
    `UPDATE stores SET
       name = CASE WHEN $1::boolean AND $2::text IS NOT NULL THEN $2 ELSE name END,
       address = CASE WHEN $3::boolean THEN $4 ELSE address END,
       phone = CASE WHEN $5::boolean THEN $6 ELSE phone END,
       email = CASE WHEN $7::boolean THEN $8 ELSE email END,
       currency = CASE WHEN $9::boolean AND $10::text IS NOT NULL THEN $10 ELSE currency END,
       receipt_footer = CASE WHEN $11::boolean THEN $12 ELSE receipt_footer END,
       momo_number = CASE WHEN $13::boolean THEN $14 ELSE momo_number END,
       om_number = CASE WHEN $15::boolean THEN $16 ELSE om_number END,
       logo_url = CASE WHEN $17::boolean THEN $18 ELSE logo_url END
     WHERE id = $19
     RETURNING id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url`,
    [
      hasName,
      name ? String(name).trim().slice(0, 120) : null,
      hasAddress,
      address ? String(address).trim().slice(0, 240) : null,
      hasPhone,
      phone ? String(phone).trim().slice(0, 40) : null,
      hasEmail,
      email ? String(email).trim().slice(0, 120) : null,
      hasCurrency,
      currency ? String(currency).trim().slice(0, 10) : null,
      hasFooter,
      receipt_footer ? String(receipt_footer).trim().slice(0, 300) : null,
      hasMomo,
      momo_number ? String(momo_number).trim().slice(0, 40) : null,
      hasOm,
      om_number ? String(om_number).trim().slice(0, 40) : null,
      hasLogo,
      logo_url ? String(logo_url).trim() : null,
      req.user.store_id,
    ]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Store not found' });
  res.json(rows[0]);
});

// ---- Google Sign-In / Sign-Up & Multi-Store Management ----

// GET /api/auth/google/config — Public client configuration (never exposes secrets)
router.get('/google/config', (req, res) => {
  const clientId = getPublicGoogleClientId();
  res.json({
    enabled: isGoogleAuthEnabled(),
    client_id: clientId,
  });
});

// POST /api/auth/google — Verify Google ID token; sign in existing owner/manager
// or return a short-lived onboarding token for new store creation.
router.post('/google', googleAuthRateLimiter, async (req, res) => {
  try {
    const { id_token, device_id } = req.body || {};
    const verified = await verifyGoogleIdToken(id_token);
    if (!verified.ok) {
      return res.status(verified.status).json({ error: verified.error });
    }
    const { sub, email, name, picture } = verified.profile;

    // 1. Direct match by verified Google subject identifier
    let userRes = await pool.query('SELECT * FROM users WHERE google_sub = $1 LIMIT 1', [sub]);
    let user = userRes.rows[0] || null;

    if (user && !user.active) {
      return res.status(403).json({ error: 'This account has been deactivated.' });
    }

    // 2. Existing active owner/manager with the same verified email (auto-link once)
    if (!user) {
      const emailRes = await pool.query('SELECT * FROM users WHERE lower(email) = lower($1) LIMIT 1', [email]);
      const existing = emailRes.rows[0] || null;
      if (existing) {
        if (!existing.active) {
          return res.status(403).json({ error: 'This account has been deactivated.' });
        }
        if (existing.is_preset) {
          return res.status(403).json({ error: 'Built-in demo accounts cannot be linked to Google.' });
        }
        if (existing.role === 'seller') {
          return res.status(403).json({
            error: 'Google Sign-In is for store owners and managers. Cashiers should tap their name or use their PIN.',
          });
        }
        if (existing.google_sub && existing.google_sub !== sub) {
          return res.status(409).json({
            error: 'This email is already linked to a different Google account.',
          });
        }
        // Refuse hijacking an unclaimed placeholder guest admin row
        const guestCheck = await pool.query(
          `SELECT 1 FROM users WHERE id = $1 AND (${GUEST_ADMIN_SQL})`,
          [existing.id]
        );
        if (guestCheck.rows[0]) {
          return res.status(409).json({
            error: 'Please complete store setup before linking a Google account.',
          });
        }

        const linkedRes = await pool.query(
          `UPDATE users
           SET google_sub = $1,
               avatar_url = COALESCE(NULLIF(avatar_url, ''), $2),
               last_login_at = now()
           WHERE id = $3
           RETURNING *`,
          [sub, picture, existing.id]
        );
        user = linkedRes.rows[0];
        await ensureStoreMembership(pool, user.id, user.store_id, user.role);
        pool
          .query(
            "INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'google_account_linked', $3)",
            [user.store_id, user.id, JSON.stringify({ email, via: 'sign_in' })]
          )
          .catch(() => {});
      }
    }

    // 3. Brand-new Google user -> issue short-lived onboarding token for 1-step store creation
    if (!user) {
      const allowed = await areNewRegistrationsAllowed(pool);
      if (!allowed) {
        return res.status(403).json({ error: 'New store registrations are temporarily paused.' });
      }
      const onboardingToken = signGoogleOnboardingToken(verified.profile);
      return res.json({
        status: 'needs_store',
        onboarding_token: onboardingToken,
        profile: { name, email, picture },
      });
    }

    if (user.role === 'seller') {
      return res.status(403).json({
        error: 'Google Sign-In is for store owners and managers. Cashiers should tap their name or use their PIN.',
      });
    }

    // Check store suspension; if home store is suspended, fall back to another active membership if any
    await ensureStoreMembership(pool, user.id, user.store_id, user.role);
    const stores = await listUserStores(pool, user.id, user.store_id);
    const activeStore = stores.find((s) => Number(s.id) === Number(user.store_id) && s.status !== 'suspended')
      || stores.find((s) => s.status !== 'suspended')
      || stores[0]
      || null;

    if (!activeStore) {
      return res.status(403).json({ error: 'No store is currently assigned to this account.' });
    }
    if (activeStore.status === 'suspended') {
      return res.status(403).json({ error: 'Store access has been suspended by platform administrator' });
    }

    const cleanDeviceId = typeof device_id === 'string' && device_id.trim()
      ? device_id.trim().slice(0, 128)
      : typeof req.headers['x-device-id'] === 'string' && req.headers['x-device-id'].trim()
      ? req.headers['x-device-id'].trim().slice(0, 128)
      : null;

    if (cleanDeviceId && (await isDeviceRevoked(pool, cleanDeviceId, activeStore.id))) {
      return res.status(403).json({ error: 'Device has been revoked by store administrator' });
    }

    pool
      .query('UPDATE users SET last_login_at = now(), avatar_url = COALESCE(NULLIF(avatar_url, \'\'), $2) WHERE id = $1', [
        user.id,
        picture,
      ])
      .catch(() => {});

    if (cleanDeviceId) {
      pool
        .query('UPDATE devices SET last_seen_at = now() WHERE device_id = $1 AND store_id = $2', [
          cleanDeviceId,
          activeStore.id,
        ])
        .catch(() => {});
    }

    const payload = tokenPayload({ ...user, store_id: activeStore.id, role: activeStore.role, is_guest: false });
    const token = signUserToken(payload, {
      tokenVersion: user.token_version,
      expiresIn: '30d',
      deviceId: cleanDeviceId,
      authMethod: 'google',
    });
    const storeList = stores.map((s) => ({ ...s, is_current: Number(s.id) === Number(activeStore.id) }));

    res.json({
      status: 'signed_in',
      token,
      user: payload,
      store: {
        id: activeStore.id,
        name: activeStore.name,
        address: activeStore.address,
        phone: activeStore.phone,
        email: activeStore.email,
        currency: activeStore.currency,
        receipt_footer: activeStore.receipt_footer,
        momo_number: activeStore.momo_number,
        om_number: activeStore.om_number,
        logo_url: activeStore.logo_url,
      },
      stores: storeList,
    });
  } catch (err) {
    console.error('Google auth error:', err);
    res.status(500).json({ error: 'Server error during Google sign-in' });
  }
});

// POST /api/auth/google/complete-signup — Create the new store & owner account from a Google onboarding token
router.post('/google/complete-signup', googleAuthRateLimiter, async (req, res) => {
  const { onboarding_token, store_name, currency, phone, address, pin } = req.body || {};
  const profile = verifyGoogleOnboardingToken(onboarding_token);
  if (!profile) {
    return res.status(401).json({ error: 'Google sign-up session expired. Please continue with Google again.' });
  }

  const cleanStoreName = typeof store_name === 'string' ? store_name.trim().slice(0, 120) : '';
  if (cleanStoreName.length < 2) {
    return res.status(400).json({ error: 'Store name is required (at least 2 characters)' });
  }

  let pinHash = null;
  if (pin !== undefined && pin !== null && String(pin).trim().length > 0) {
    const pinIssue = pinProblem(String(pin).trim());
    if (pinIssue) return res.status(400).json({ error: pinIssue });
    pinHash = await bcrypt.hash(String(pin).trim(), 10);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const allowed = await areNewRegistrationsAllowed(client);
    if (!allowed) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'New store registrations are temporarily paused.' });
    }

    const dup = await client.query(
      'SELECT id FROM users WHERE google_sub = $1 OR lower(email) = lower($2) LIMIT 1',
      [profile.sub, profile.email]
    );
    if (dup.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'An account with this Google profile already exists. Please sign in instead.' });
    }

    const storeCurrency = sanitizeCurrency(currency);
    const storePhone = phone ? String(phone).trim().slice(0, 40) : null;
    const storeAddress = address ? String(address).trim().slice(0, 240) : null;

    const storeRes = await client.query(
      `INSERT INTO stores (name, phone, address, currency, email, setup_completed)
       VALUES ($1, $2, $3, $4, $5, true)
       RETURNING id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url, status, plan`,
      [cleanStoreName, storePhone, storeAddress, storeCurrency, profile.email]
    );
    const store = storeRes.rows[0];

    // Passwordless by construction: owner signs in with Google (and optional PIN/password later).
    const randomHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
    const userRes = await client.query(
      `INSERT INTO users (
         store_id, name, email, password_hash, pin_hash, pin_set_at,
         role, max_discount_percent, avatar_url, google_sub,
         active, is_passwordless, is_preset, last_login_at
       )
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::text IS NULL THEN NULL ELSE now() END,
               'admin', 100, $6, $7, true, true, false, now())
       RETURNING *`,
      [store.id, profile.name, profile.email, randomHash, pinHash, profile.picture, profile.sub]
    );
    const user = userRes.rows[0];

    await ensureStoreMembership(client, user.id, store.id, 'admin');

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details)
       VALUES ($1, $2, 'google_store_signup', $3)`,
      [store.id, user.id, JSON.stringify({ email: profile.email, store_name: cleanStoreName })]
    );

    await client.query('COMMIT');

    const payload = tokenPayload({ ...user, store_id: store.id, role: 'admin', is_guest: false });
    const token = signUserToken(payload, { tokenVersion: user.token_version, expiresIn: '30d' });
    const stores = [{ ...store, role: 'admin', is_current: true }];

    res.status(201).json({
      ok: true,
      token,
      user: payload,
      store: {
        id: store.id,
        name: store.name,
        address: store.address,
        phone: store.phone,
        email: store.email,
        currency: store.currency,
        receipt_footer: store.receipt_footer,
        momo_number: store.momo_number,
        om_number: store.om_number,
        logo_url: store.logo_url,
      },
      stores,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') {
      return res.status(409).json({ error: 'An account with this Google profile already exists.' });
    }
    console.error('Google complete-signup error:', err);
    res.status(500).json({ error: 'Could not create store account' });
  } finally {
    client.release();
  }
});

// POST /api/auth/google/link — Link Google identity to the signed-in owner/manager account
router.post('/google/link', requireAuth, requireManager, googleAuthRateLimiter, async (req, res) => {
  const { id_token } = req.body || {};
  const verified = await verifyGoogleIdToken(id_token);
  if (!verified.ok) {
    return res.status(verified.status).json({ error: verified.error });
  }
  const { sub, email, picture } = verified.profile;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const conflictSub = await client.query(
      'SELECT id FROM users WHERE google_sub = $1 AND id <> $2 LIMIT 1',
      [sub, req.user.id]
    );
    if (conflictSub.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This Google account is already linked to another MAGIDA account.' });
    }

    const currentRes = await client.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [req.user.id]);
    const current = currentRes.rows[0];
    if (!current || !current.active) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'User not found' });
    }

    // Replace placeholder *.local addresses with the verified Google email if unused.
    let nextEmail = current.email;
    if (/\.local$/i.test(current.email || '')) {
      const emailCheck = await client.query(
        'SELECT id FROM users WHERE lower(email) = lower($1) AND id <> $2 LIMIT 1',
        [email, req.user.id]
      );
      if (!emailCheck.rows[0]) {
        nextEmail = email;
      }
    }

    const updatedRes = await client.query(
      `UPDATE users
       SET google_sub = $1,
           email = $2,
           avatar_url = COALESCE(NULLIF(avatar_url, ''), $3),
           is_preset = false,
           token_version = COALESCE(token_version, 1) + 1
       WHERE id = $4
       RETURNING *`,
      [sub, nextEmail, picture, req.user.id]
    );
    const updated = updatedRes.rows[0];

    await ensureStoreMembership(client, updated.id, req.user.store_id, req.user.role);
    if (req.user.role === 'admin') {
      await client.query('UPDATE stores SET setup_completed = true WHERE id = $1', [req.user.store_id]);
      await client.query(
        `UPDATE users SET active = false, token_version = COALESCE(token_version, 1) + 1
         WHERE store_id = $1 AND id <> $2 AND (${GUEST_ADMIN_SQL})`,
        [req.user.store_id, updated.id]
      );
      await retirePresetAccounts(client, req.user.store_id);
    }

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details)
       VALUES ($1, $2, 'google_account_linked', $3)`,
      [req.user.store_id, req.user.id, JSON.stringify({ email, via: 'settings' })]
    );

    await client.query('COMMIT');

    const payload = tokenPayload({ ...updated, store_id: req.user.store_id, role: req.user.role, is_guest: false });
    const token = signUserToken(payload, { tokenVersion: updated.token_version, expiresIn: '30d' });
    const stores = await listUserStores(pool, updated.id, req.user.store_id);
    const storeRes = await pool.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
      [req.user.store_id]
    );

    res.json({ ok: true, token, user: payload, store: storeRes.rows[0] || null, stores });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') {
      return res.status(409).json({ error: 'This Google account is already linked to another MAGIDA account.' });
    }
    console.error('Google link error:', err);
    res.status(500).json({ error: 'Could not link Google account' });
  } finally {
    client.release();
  }
});

// DELETE /api/auth/google/link — Unlink Google identity (only if password or PIN remains set)
router.delete('/google/link', requireAuth, requireManager, passwordChangeRateLimiter, async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [req.user.id]);
  const user = rows[0];
  if (!user) return res.status(404).json({ error: 'User not found' });

  const hasPassword = Boolean(user.password_hash && !user.is_passwordless);
  const hasPin = Boolean(user.pin_hash);
  if (!hasPassword && !hasPin) {
    return res.status(400).json({
      error: 'Set a password or Admin PIN before disconnecting Google so you do not get locked out.',
    });
  }

  const updatedRes = await pool.query(
    'UPDATE users SET google_sub = NULL, token_version = COALESCE(token_version, 1) + 1 WHERE id = $1 RETURNING *',
    [req.user.id]
  );
  const updated = updatedRes.rows[0];
  pool
    .query(
      "INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'google_account_unlinked', $3)",
      [req.user.store_id, req.user.id, JSON.stringify({ email: user.email })]
    )
    .catch(() => {});

  const payload = tokenPayload({ ...updated, store_id: req.user.store_id, role: req.user.role, is_guest: false });
  const token = signUserToken(payload, {
    tokenVersion: updated.token_version,
    expiresIn: '30d',
    deviceId: req.user.device_id,
    authMethod: req.user.auth_method,
  });
  res.json({ ok: true, token, user: payload });
});

// GET /api/auth/stores — List stores accessible to the signed-in owner/manager
router.get('/stores', requireAuth, requireManager, async (req, res) => {
  await ensureStoreMembership(pool, req.user.id, req.user.store_id, req.user.role);
  const stores = await listUserStores(pool, req.user.id, req.user.store_id);
  res.json({ stores });
});

// POST /api/auth/stores — Create an additional store owned by the signed-in owner and switch into it
router.post('/stores', requireAuth, requireAdmin, googleAuthRateLimiter, async (req, res) => {
  if (req.user.is_guest) {
    return res.status(403).json({ error: 'Claim your store account before creating additional stores.' });
  }
  const { name, currency, phone, address, receipt_footer } = req.body || {};
  const cleanName = typeof name === 'string' ? name.trim().slice(0, 120) : '';
  if (cleanName.length < 2) {
    return res.status(400).json({ error: 'Store name is required (at least 2 characters)' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const allowed = await areNewRegistrationsAllowed(client);
    if (!allowed) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'New store registrations are temporarily paused.' });
    }

    // Keep the user's current store membership guaranteed before adding the new store
    await ensureStoreMembership(client, req.user.id, req.user.store_id, req.user.role);

    const storeRes = await client.query(
      `INSERT INTO stores (name, phone, address, currency, receipt_footer, email, setup_completed)
       VALUES ($1, $2, $3, $4, $5, $6, true)
       RETURNING id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url, status, plan`,
      [
        cleanName,
        phone ? String(phone).trim().slice(0, 40) : null,
        address ? String(address).trim().slice(0, 240) : null,
        sanitizeCurrency(currency),
        receipt_footer ? String(receipt_footer).trim().slice(0, 300) : null,
        /\.local$/i.test(req.user.email || '') ? null : req.user.email,
      ]
    );
    const store = storeRes.rows[0];
    await ensureStoreMembership(client, req.user.id, store.id, 'admin');

    const userRes = await client.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [req.user.id]);
    const user = userRes.rows[0];

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details)
       VALUES ($1, $2, 'store_created', $3)`,
      [store.id, req.user.id, JSON.stringify({ name: cleanName, currency: store.currency })]
    );

    await client.query('COMMIT');

    const payload = tokenPayload({ ...user, store_id: store.id, role: 'admin', is_guest: false });
    const token = signUserToken(payload, { tokenVersion: user.token_version, expiresIn: '30d' });
    const stores = await listUserStores(pool, req.user.id, store.id);

    res.status(201).json({
      ok: true,
      token,
      user: payload,
      store: {
        id: store.id,
        name: store.name,
        address: store.address,
        phone: store.phone,
        email: store.email,
        currency: store.currency,
        receipt_footer: store.receipt_footer,
        momo_number: store.momo_number,
        om_number: store.om_number,
        logo_url: store.logo_url,
      },
      stores,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Create store error:', err);
    res.status(500).json({ error: 'Could not create store' });
  } finally {
    client.release();
  }
});

// POST /api/auth/stores/switch — Issue a fresh JWT scoped to another store the user belongs to
router.post('/stores/switch', requireAuth, requireManager, googleAuthRateLimiter, async (req, res) => {
  const targetStoreId = parsePositiveInt(req.body?.store_id);
  if (!targetStoreId) {
    return res.status(400).json({ error: 'Valid store_id is required' });
  }

  const userRes = await pool.query('SELECT * FROM users WHERE id = $1 AND active = true LIMIT 1', [req.user.id]);
  const user = userRes.rows[0];
  if (!user) return res.status(401).json({ error: 'Account is no longer active' });

  let targetRole = null;
  if (Number(targetStoreId) === Number(user.store_id) && (user.role === 'admin' || user.role === 'manager')) {
    targetRole = user.role;
    await ensureStoreMembership(pool, user.id, targetStoreId, targetRole);
  } else {
    const memRes = await pool.query(
      'SELECT role FROM store_memberships WHERE user_id = $1 AND store_id = $2 LIMIT 1',
      [user.id, targetStoreId]
    );
    targetRole = memRes.rows[0]?.role || null;
  }

  if (!targetRole) {
    return res.status(403).json({ error: 'You do not have access to this store.' });
  }

  const storeRes = await pool.query(
    'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url, status, suspended_reason FROM stores WHERE id = $1 LIMIT 1',
    [targetStoreId]
  );
  const store = storeRes.rows[0];
  if (!store) return res.status(404).json({ error: 'Store not found' });
  if (store.status === 'suspended') {
    return res.status(403).json({
      error: store.suspended_reason
        ? `Store access suspended: ${store.suspended_reason}`
        : 'Store access has been suspended by platform administrator',
    });
  }

  pool
    .query(
      "INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'store_switched', $3)",
      [targetStoreId, user.id, JSON.stringify({ from_store_id: req.user.store_id })]
    )
    .catch(() => {});

  const payload = tokenPayload({ ...user, store_id: targetStoreId, role: targetRole, is_guest: false });
  const token = signUserToken(payload, {
    tokenVersion: user.token_version,
    expiresIn: '30d',
    deviceId: req.user.device_id,
    authMethod: req.user.auth_method,
  });
  const stores = await listUserStores(pool, user.id, targetStoreId);

  res.json({
    ok: true,
    token,
    user: payload,
    store: {
      id: store.id,
      name: store.name,
      address: store.address,
      phone: store.phone,
      email: store.email,
      currency: store.currency,
      receipt_footer: store.receipt_footer,
      momo_number: store.momo_number,
      om_number: store.om_number,
      logo_url: store.logo_url,
    },
    stores,
  });
});

module.exports = wrapRouter(router);
