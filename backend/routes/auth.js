const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const { JWT_SECRET, requireAuth, requireAdmin } = require('../middleware/auth');
const { loginRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const STAFF_ROLES = ['manager', 'seller'];

function tokenPayload(user) {
  return {
    id: user.id,
    store_id: user.store_id,
    role: user.role,
    name: user.name,
    email: user.email,
    max_discount_percent: Number(user.max_discount_percent ?? 0),
    avatar_url: user.avatar_url || null,
  };
}

// POST /api/auth/login
router.post('/login', loginRateLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;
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

    const payload = tokenPayload(user);
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });

    // The store travels with the login so a device can print a complete receipt
    // (store name, address, phone) while it is entirely offline.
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

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, store_id, name, email, role, active, max_discount_percent, avatar_url FROM users WHERE id = $1',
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
    const { name, email, password, role, max_discount_percent } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email and password required' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    const staffRole = STAFF_ROLES.includes(role) ? role : 'seller';
    const discount = Math.min(100, Math.max(0, Number(max_discount_percent) || 0));

    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, role, max_discount_percent)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, email, role, active, created_at, max_discount_percent`,
      [req.user.store_id, String(name).trim(), String(email).toLowerCase().trim(), hash, staffRole, discount]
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
  const { active, role, max_discount_percent, name } = req.body;
  if (role !== undefined && !STAFF_ROLES.includes(role)) {
    return res.status(400).json({ error: 'Role must be manager or seller' });
  }
  const discount =
    max_discount_percent === undefined ? null : Math.min(100, Math.max(0, Number(max_discount_percent) || 0));

  const { rows } = await pool.query(
    `UPDATE users SET
       active = COALESCE($1, active),
       role = COALESCE($2, role),
       max_discount_percent = COALESCE($3, max_discount_percent),
       name = COALESCE($4, name)
     WHERE id = $5 AND store_id = $6 AND role <> 'admin'
     RETURNING id, name, email, role, active, max_discount_percent`,
    [active ?? null, role ?? null, discount, name ?? null, req.params.id, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });
  res.json(rows[0]);
});

// POST /api/auth/sellers/:id/password — admin resets a staff password
router.post('/sellers/:id/password', requireAuth, requireAdmin, async (req, res) => {
  const { password } = req.body;
  if (!password || String(password).length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }
  const hash = await bcrypt.hash(String(password), 10);
  const { rows } = await pool.query(
    `UPDATE users SET password_hash = $1
     WHERE id = $2 AND store_id = $3 AND role <> 'admin'
     RETURNING id, name, email`,
    [hash, req.params.id, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Staff member not found' });
  res.json({ ok: true, user: rows[0] });
});

// POST /api/auth/password — any signed-in user changes their own password
router.post('/password', requireAuth, async (req, res) => {
  const { current_password, new_password } = req.body;
  if (!current_password || !new_password) {
    return res.status(400).json({ error: 'Current and new password required' });
  }
  if (String(new_password).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });
  const valid = await bcrypt.compare(current_password, rows[0].password_hash);
  if (!valid) return res.status(401).json({ error: 'Current password is incorrect' });

  const hash = await bcrypt.hash(String(new_password), 10);
  await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);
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
  const { rows } = await pool.query(
    `UPDATE stores SET
       name = COALESCE($1, name),
       address = COALESCE($2, address),
       phone = COALESCE($3, phone),
       email = COALESCE($4, email),
       currency = COALESCE($5, currency),
       receipt_footer = COALESCE($6, receipt_footer),
       momo_number = COALESCE($7, momo_number),
       om_number = COALESCE($8, om_number),
       logo_url = COALESCE($9, logo_url)
     WHERE id = $10
     RETURNING id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url`,
    [
      name ? String(name).trim() : null,
      address !== undefined ? (address ? String(address).trim() : null) : null,
      phone !== undefined ? (phone ? String(phone).trim() : null) : null,
      email !== undefined ? (email ? String(email).trim() : null) : null,
      currency ? String(currency).trim() : null,
      receipt_footer !== undefined ? (receipt_footer ? String(receipt_footer).trim() : null) : null,
      momo_number !== undefined ? (momo_number ? String(momo_number).trim() : null) : null,
      om_number !== undefined ? (om_number ? String(om_number).trim() : null) : null,
      logo_url !== undefined ? (logo_url ? String(logo_url).trim() : null) : null,
      req.user.store_id,
    ]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Store not found' });
  res.json(rows[0]);
});

module.exports = router;
