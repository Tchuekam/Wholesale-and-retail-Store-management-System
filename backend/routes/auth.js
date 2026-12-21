const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const pool = require('../db');
const { requireAuth, requireAdmin, signUserToken } = require('../middleware/auth');
const {
  loginRateLimiter,
  guestSessionRateLimiter,
  passwordChangeRateLimiter,
  sellerEntryRateLimiter,
} = require('../middleware/rateLimit');
const { wrapRouter, parsePositiveInt, isSafeImageUrl } = require('../middleware/asyncHandler');
const { retirePresetAccounts } = require('../lib/presetAccounts');
const { isStoreClaimed } = require('../lib/storeClaim');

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
  };
}

function isValidEmailFormat(email) {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (trimmed.length < 3 || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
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

    pool
      .query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id])
      .catch((err) => console.error('last_login_at update failed:', err));

    if (device_id) {
      pool
        .query('UPDATE devices SET last_seen_at = now() WHERE device_id = $1 AND store_id = $2', [
          String(device_id),
          user.store_id,
        ])
        .catch(() => {});
    }

    const payload = tokenPayload(user);
    const token = signUserToken(payload, { tokenVersion: user.token_version, expiresIn: '30d' });

    const store = await pool.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
      [user.store_id]
    );

    res.json({ token, user: payload, store: store.rows[0] || null });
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

    pool
      .query('UPDATE users SET failed_pin_attempts = 0, pin_locked_until = NULL, last_login_at = now() WHERE id = $1', [
        user.id,
      ])
      .catch((err) => console.error('last_login_at update failed:', err));

    if (device_id) {
      pool
        .query('UPDATE devices SET last_seen_at = now() WHERE device_id = $1 AND store_id = $2', [
          String(device_id),
          user.store_id,
        ])
        .catch(() => {});
    }

    const payload = tokenPayload(user);
    const token = signUserToken(payload, { tokenVersion: user.token_version, expiresIn: '30d' });

    const store = await pool.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
      [user.store_id]
    );

    res.json({ token, user: payload, store: store.rows[0] || null });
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

    const { rows } = await pool.query(
      "SELECT * FROM users WHERE id = $1 AND active = true AND role = 'seller'",
      [parsedUserId]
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

    const storeRes = await pool.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url, allow_open_seller_entry FROM stores WHERE id = $1',
      [user.store_id]
    );
    const store = storeRes.rows[0];
    if (store && store.allow_open_seller_entry === false) {
      return res.status(403).json({ error: 'This store requires a PIN for cashier sign-in.' });
    }

    if (device_id) {
      pool
        .query('UPDATE devices SET last_seen_at = now() WHERE device_id = $1 AND store_id = $2', [
          String(device_id),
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
        [user.store_id, user.id, device_id ? String(device_id) : null, JSON.stringify({ ip: req.ip || null })]
      )
      .catch((err) => console.error('audit log write failed:', err));

    const payload = { ...tokenPayload(user), is_guest: false };
    const token = signUserToken(payload, { tokenVersion: user.token_version, expiresIn: '12h' });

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
    'UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = $1 AND store_id = $2',
    [req.user.id, req.user.store_id]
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
    `SELECT id, store_id, name, email, role, active, max_discount_percent, avatar_url,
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
  const payload = tokenPayload({ ...user, is_guest: req.user.is_guest });
  const expiresIn = user.role === 'seller' ? '12h' : '30d';
  const token = signUserToken(payload, { tokenVersion: user.token_version, expiresIn });

  const store = await pool.query(
    'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
    [user.store_id]
  );

  res.json({ token, user: payload, store: store.rows[0] || null });
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res) => {
  if (!req.user?.id) {
    return res.status(401).json({ error: 'User session required' });
  }
  const { rows } = await pool.query(
    'SELECT id, store_id, name, email, role, active, max_discount_percent, avatar_url, pin_hash, password_hash, is_passwordless FROM users WHERE id = $1',
    [req.user.id]
  );
  if (!rows[0] || !rows[0].active) return res.status(401).json({ error: 'Account is no longer active' });
  const store = await pool.query(
    'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
    [rows[0].store_id]
  );
  res.json({ user: tokenPayload({ ...rows[0], is_guest: req.user.is_guest }), store: store.rows[0] || null });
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
  res.json(rows[0]);
});

// POST /api/auth/sellers/:id/pin — admin sets a staff member's PIN
router.post('/sellers/:id/pin', requireAuth, requireAdmin, async (req, res) => {
  const sellerId = parsePositiveInt(req.params.id);
  if (!sellerId) return res.status(400).json({ error: 'Invalid staff member ID' });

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
     WHERE id = $2 AND store_id = $3
     RETURNING *`,
    [pinHash, req.user.id, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });

  const updated = rows[0];
  if (updated.role === 'admin' && pinHash) {
    await retirePresetAccounts(pool, updated.store_id);
  }
  const payload = tokenPayload({ ...updated, is_guest: req.user.is_guest });
  const expiresIn = updated.role === 'seller' ? '12h' : '30d';
  const token = signUserToken(payload, { tokenVersion: updated.token_version, expiresIn });

  res.json({ ok: true, token, user: payload });
});

// POST /api/auth/sellers/:id/password — admin resets a staff password
router.post('/sellers/:id/password', requireAuth, requireAdmin, async (req, res) => {
  const sellerId = parsePositiveInt(req.params.id);
  if (!sellerId) return res.status(400).json({ error: 'Invalid staff member ID' });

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

  const { current_password, new_password } = req.body;
  if (!new_password || String(new_password).trim().length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }
  const { rows } = await pool.query(
    'SELECT * FROM users WHERE id = $1 AND store_id = $2',
    [req.user.id, req.user.store_id]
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
     WHERE id = $2 AND store_id = $3
     RETURNING *`,
    [hash, req.user.id, req.user.store_id]
  );
  const updated = updatedRes.rows[0];
  if (!updated) return res.status(404).json({ error: 'User not found' });
  if (updated.role === 'admin') {
    await retirePresetAccounts(pool, updated.store_id);
  }
  const payload = tokenPayload({ ...updated, is_guest: req.user.is_guest });
  const expiresIn = updated.role === 'seller' ? '12h' : '30d';
  const token = signUserToken(payload, { tokenVersion: updated.token_version, expiresIn });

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
    'UPDATE users SET avatar_url = $1 WHERE id = $2 AND store_id = $3 RETURNING id, name, email, avatar_url',
    [avatar_url ? String(avatar_url).trim() : null, req.user.id, req.user.store_id]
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

module.exports = wrapRouter(router);
