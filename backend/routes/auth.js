const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const { JWT_SECRET, requireAuth, requireAdmin } = require('../middleware/auth');
const { loginRateLimiter, sellerEntryRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const STAFF_ROLES = ['manager', 'seller'];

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
    has_password: Boolean(user.password_hash && !user.is_passwordless && user.password_hash !== '$2a$10$VXdqxqYHSJlERCi2D6w7uOBMNpyntocmdNUia/L87KJxAcVkk.Xfa'),
    has_pin: Boolean(user.pin_hash),
  };
}

// POST /api/auth/guest-session — Seamless zero-friction entry for first launch & guest admins
router.post('/guest-session', async (req, res) => {
  try {
    // Ensure store 1 exists
    let storeRes = await pool.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = 1'
    );
    let store = storeRes.rows[0];
    if (!store) {
      await pool.query(
        "INSERT INTO stores (id, name, currency) VALUES (1, 'Supermarché', 'XAF') ON CONFLICT (id) DO NOTHING"
      );
      storeRes = await pool.query(
        'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = 1'
      );
      store = storeRes.rows[0];
    }

    // Find or create default admin
    let adminRes = await pool.query(
      "SELECT * FROM users WHERE store_id = $1 AND role = 'admin' AND active = true ORDER BY id ASC LIMIT 1",
      [store.id]
    );
    let user = adminRes.rows[0];
    if (!user) {
      // Passwordless by construction: a hash of random bytes keeps the NOT NULL
      // column satisfied without shipping every fresh install a guessable owner
      // password. Guest admins are reached through guest mode, not /auth/login.
      const hash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
      const insert = await pool.query(
        `INSERT INTO users (store_id, name, email, password_hash, role, max_discount_percent, is_passwordless)
         VALUES ($1, 'Administrateur', 'admin@store.local', $2, 'admin', 100, true)
         RETURNING *`,
        [store.id, hash]
      );
      user = insert.rows[0];
    }

    const payload = tokenPayload({ ...user, is_guest: true });
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });

    res.json({ token, user: payload, store });
  } catch (err) {
    console.error('Guest session creation error:', err);
    res.status(500).json({ error: 'Server error initializing guest session' });
  }
});

// POST /api/auth/claim-admin — Set/Update admin profile, optional password, and optional PIN from Settings
router.post('/claim-admin', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { name, email, password, pin } = req.body;
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Administrator name is required' });
    }

    const adminName = String(name).trim();
    const adminEmail = email ? String(email).trim().toLowerCase() : `admin@store.local`;

    // Check if email taken by another user in the system
    const check = await pool.query(
      'SELECT id FROM users WHERE lower(email) = lower($1) AND id <> $2',
      [adminEmail, req.user.id]
    );
    if (check.rows[0]) {
      return res.status(409).json({ error: 'This email is already in use by another account' });
    }

    let passwordHash = undefined;
    let isPasswordless = true;
    if (password !== undefined && password !== null) {
      const passStr = String(password).trim();
      if (passStr.length > 0) {
        if (passStr.length < 6) {
          return res.status(400).json({ error: 'Password must be at least 6 characters' });
        }
        passwordHash = await bcrypt.hash(passStr, 10);
        isPasswordless = false;
      }
    }

    let pinHash = undefined;
    if (pin !== undefined && pin !== null) {
      const pinStr = String(pin).trim();
      pinHash = pinStr.length > 0 ? await bcrypt.hash(pinStr, 10) : null;
    }

    const { rows } = await pool.query(
      `UPDATE users SET
         name = $1,
         email = $2,
         password_hash = CASE WHEN $3::text IS NOT NULL THEN $3 ELSE password_hash END,
         is_passwordless = $4,
         pin_hash = CASE WHEN $5::boolean THEN $6 ELSE pin_hash END
       WHERE id = $7 AND store_id = $8
       RETURNING *`,
      [
        adminName,
        adminEmail,
        passwordHash || null,
        isPasswordless,
        pin !== undefined,
        pinHash !== undefined ? pinHash : null,
        req.user.id,
        req.user.store_id,
      ]
    );

    if (!rows[0]) return res.status(404).json({ error: 'User not found' });

    const updatedUser = rows[0];
    const payload = tokenPayload({ ...updatedUser, is_guest: false });
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });

    const storeRes = await pool.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
      [req.user.store_id]
    );

    res.json({ ok: true, token, user: payload, store: storeRes.rows[0] || null });
  } catch (err) {
    console.error('Claim admin error:', err);
    res.status(500).json({ error: 'Server error updating admin account' });
  }
});

// POST /api/auth/login
router.post('/login', loginRateLimiter, async (req, res) => {
  try {
    const { email, password, device_id } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    const { rows } = await pool.query(
      'SELECT * FROM users WHERE lower(email) = lower($1) AND active = true',
      [String(email).trim()]
    );
    const user = rows[0];
    if (!user) return res.status(401).json({ error: 'Invalid email or password' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid email or password' });

    pool
      .query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id])
      .catch((err) => console.error('last_login_at update failed:', err));

    if (device_id) {
      pool
        .query('UPDATE devices SET last_seen_at = now() WHERE device_id = $1', [device_id])
        .catch(() => {});
    }

    const payload = tokenPayload(user);
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });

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
    if (user_id) {
      const { rows } = await pool.query('SELECT * FROM users WHERE id = $1 AND active = true', [user_id]);
      user = rows[0];
    } else if (email) {
      const { rows } = await pool.query('SELECT * FROM users WHERE lower(email) = lower($1) AND active = true', [
        String(email).trim(),
      ]);
      user = rows[0];
    }

    if (!user) {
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
      const attempts = (Number(user.failed_pin_attempts) || 0) + 1;
      if (attempts >= 5) {
        await pool.query(
          "UPDATE users SET failed_pin_attempts = 0, pin_locked_until = now() + interval '5 minutes' WHERE id = $1",
          [user.id]
        );
        return res.status(429).json({
          error: 'Account locked for 5 minutes after 5 incorrect PIN attempts. Use password to sign in.',
        });
      } else {
        await pool.query('UPDATE users SET failed_pin_attempts = $1 WHERE id = $2', [attempts, user.id]);
        const remaining = 5 - attempts;
        return res.status(401).json({
          error: `Incorrect PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before temporary lockout.`,
        });
      }
    }

    pool
      .query('UPDATE users SET failed_pin_attempts = 0, pin_locked_until = NULL, last_login_at = now() WHERE id = $1', [
        user.id,
      ])
      .catch((err) => console.error('last_login_at update failed:', err));

    if (device_id) {
      pool
        .query('UPDATE devices SET last_seen_at = now() WHERE device_id = $1', [device_id])
        .catch(() => {});
    }

    const payload = tokenPayload(user);
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });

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
    if (!user_id) return res.status(400).json({ error: 'Cashier is required' });

    const { rows } = await pool.query(
      "SELECT * FROM users WHERE id = $1 AND active = true AND role = 'seller'",
      [user_id]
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
      pool.query('UPDATE devices SET last_seen_at = now() WHERE device_id = $1', [device_id]).catch(() => {});
    }
    pool
      .query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id])
      .catch((err) => console.error('last_login_at update failed:', err));

    pool
      .query(
        "INSERT INTO audit_logs (store_id, user_id, device_id, action, details) VALUES ($1, $2, $3, 'seller_session_opened', $4)",
        [user.store_id, user.id, device_id || null, JSON.stringify({ ip: req.ip || null })]
      )
      .catch((err) => console.error('audit log write failed:', err));

    const payload = { ...tokenPayload(user), is_guest: false };
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '12h' });

    if (store) delete store.allow_open_seller_entry;
    res.json({ token, user: payload, store: store || null });
  } catch (err) {
    console.error('Seller session error:', err);
    res.status(500).json({ error: 'Server error opening the till' });
  }
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, store_id, name, email, role, active, max_discount_percent, avatar_url, pin_hash, password_hash, is_passwordless FROM users WHERE id = $1',
    [req.user.id]
  );
  if (!rows[0] || !rows[0].active) return res.status(401).json({ error: 'Account is no longer active' });
  const store = await pool.query(
    'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
    [req.user.store_id]
  );
  res.json({ user: tokenPayload(rows[0]), store: store.rows[0] || null });
});

// ---- Staff accounts (sellers + managers) ----

// GET /api/auth/sellers — staff list with 30-day performance for the activity view
router.get('/sellers', requireAuth, requireAdmin, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.email, u.role, u.active, u.created_at,
            u.max_discount_percent, u.last_login_at,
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
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email and password required' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    const staffRole = STAFF_ROLES.includes(role) ? role : 'seller';
    const discount = Math.min(100, Math.max(0, Number(max_discount_percent) || 0));

    const hash = await bcrypt.hash(password, 10);
    const pinHash = pin ? await bcrypt.hash(String(pin), 10) : null;

    const { rows } = await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, pin_hash, role, max_discount_percent)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, email, role, active, created_at, max_discount_percent, (pin_hash IS NOT NULL) AS has_pin`,
      [req.user.store_id, String(name).trim(), String(email).toLowerCase().trim(), hash, pinHash, staffRole, discount]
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
  const { active, role, max_discount_percent, name, pin } = req.body;
  if (role !== undefined && !STAFF_ROLES.includes(role)) {
    return res.status(400).json({ error: 'Role must be manager or seller' });
  }
  const discount =
    max_discount_percent === undefined ? null : Math.min(100, Math.max(0, Number(max_discount_percent) || 0));

  let pinHash = undefined;
  if (pin !== undefined) {
    pinHash = pin ? await bcrypt.hash(String(pin), 10) : null;
  }

  const { rows } = await pool.query(
    `UPDATE users SET
       active = COALESCE($1, active),
       role = COALESCE($2, role),
       max_discount_percent = COALESCE($3, max_discount_percent),
       name = COALESCE($4, name),
       pin_hash = CASE WHEN $5::boolean THEN $6 ELSE pin_hash END,
       pin_set_at = CASE WHEN $5::boolean THEN (CASE WHEN $6::text IS NULL THEN NULL ELSE now() END) ELSE pin_set_at END,
       failed_pin_attempts = CASE WHEN $5::boolean THEN 0 ELSE failed_pin_attempts END,
       pin_locked_until = CASE WHEN $5::boolean THEN NULL ELSE pin_locked_until END
     WHERE id = $7 AND store_id = $8 AND role <> 'admin'
     RETURNING id, name, email, role, active, max_discount_percent, (pin_hash IS NOT NULL) AS has_pin`,
    [
      active ?? null,
      role ?? null,
      discount,
      name ?? null,
      pin !== undefined,
      pinHash ?? null,
      req.params.id,
      req.user.store_id,
    ]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });
  res.json(rows[0]);
});

// POST /api/auth/sellers/:id/pin — admin sets a staff member's 4-digit PIN
router.post('/sellers/:id/pin', requireAuth, requireAdmin, async (req, res) => {
  const { pin } = req.body;
  const pinHash = pin ? await bcrypt.hash(String(pin), 10) : null;

  const { rows } = await pool.query(
    `UPDATE users SET
       pin_hash = $1,
       pin_set_at = CASE WHEN $1::text IS NULL THEN NULL ELSE now() END,
       failed_pin_attempts = 0,
       pin_locked_until = NULL
     WHERE id = $2 AND store_id = $3 AND role <> 'admin'
     RETURNING id, name, email, (pin_hash IS NOT NULL) AS has_pin`,
    [pinHash, req.params.id, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });
  res.json({ ok: true, user: rows[0] });
});

// POST /api/auth/pin — any signed-in user sets or updates their own PIN
router.post('/pin', requireAuth, async (req, res) => {
  const { pin } = req.body;
  if (pin !== null && pin !== undefined && pin !== '') {
    const pinStr = String(pin).trim();
    if (!/^\d{4,8}$/.test(pinStr)) {
      return res.status(400).json({ error: 'PIN must be 4 to 8 digits' });
    }
  }
  const pinHash = pin ? await bcrypt.hash(String(pin).trim(), 10) : null;

  await pool.query(
    'UPDATE users SET pin_hash = $1, pin_set_at = CASE WHEN $1::text IS NULL THEN NULL ELSE now() END, failed_pin_attempts = 0, pin_locked_until = NULL WHERE id = $2',
    [pinHash, req.user.id]
  );
  res.json({ ok: true });
});

// POST /api/auth/sellers/:id/password — admin resets a staff password
router.post('/sellers/:id/password', requireAuth, requireAdmin, async (req, res) => {
  const { password } = req.body;
  if (!password || String(password).length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }
  const hash = await bcrypt.hash(String(password), 10);
  const { rows } = await pool.query(
    `UPDATE users SET password_hash = $1, is_passwordless = false
     WHERE id = $2 AND store_id = $3 AND role <> 'admin'
     RETURNING id, name, email`,
    [hash, req.params.id, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });
  res.json({ ok: true, user: rows[0] });
});

// POST /api/auth/password — any signed-in user changes or sets their own password
router.post('/password', requireAuth, async (req, res) => {
  const { current_password, new_password } = req.body;
  if (!new_password || String(new_password).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }
  const { rows } = await pool.query('SELECT password_hash, is_passwordless, email FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });
  const user = rows[0];

  // If user already has a customized password set, verify current_password
  const hasExistingPassword = Boolean(user.password_hash && !user.is_passwordless);
  if (hasExistingPassword) {
    if (!current_password) {
      return res.status(400).json({ error: 'Current password is required' });
    }
    const valid = await bcrypt.compare(current_password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Current password is incorrect' });
  }

  const hash = await bcrypt.hash(String(new_password), 10);
  await pool.query('UPDATE users SET password_hash = $1, is_passwordless = false WHERE id = $2', [hash, req.user.id]);
  res.json({ ok: true });
});

// POST /api/auth/avatar — any user updates their profile picture
router.post('/avatar', requireAuth, async (req, res) => {
  const { avatar_url } = req.body;
  const { rows } = await pool.query(
    'UPDATE users SET avatar_url = $1 WHERE id = $2 RETURNING id, name, email, avatar_url',
    [avatar_url || null, req.user.id]
  );
  res.json({ ok: true, user: rows[0] });
});

// ---- Store profile (drives the receipt header) ----

// PUT /api/auth/store
router.put('/store', requireAuth, requireAdmin, async (req, res) => {
  const { name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url } = req.body;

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
      name ? String(name).trim() : null,
      hasAddress,
      address ? String(address).trim() : null,
      hasPhone,
      phone ? String(phone).trim() : null,
      hasEmail,
      email ? String(email).trim() : null,
      hasCurrency,
      currency ? String(currency).trim() : null,
      hasFooter,
      receipt_footer ? String(receipt_footer).trim() : null,
      hasMomo,
      momo_number ? String(momo_number).trim() : null,
      hasOm,
      om_number ? String(om_number).trim() : null,
      hasLogo,
      logo_url ? String(logo_url).trim() : null,
      req.user.store_id,
    ]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Store not found' });
  res.json(rows[0]);
});

module.exports = router;
