const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const { JWT_SECRET } = require('../middleware/auth');
const { ensurePresetAccounts } = require('../lib/presetAccounts');

const router = express.Router();

function tokenPayload(user) {
  // "Guest" means nobody has claimed this store yet, not "has no password".
  // Onboarding no longer asks for a password, so `is_passwordless` is now the
  // normal state for a real owner who set an Admin PIN and typed their own name
  // — flagging them as a guest put the "claim your account" banner in front of
  // someone who had just finished doing exactly that.
  const isGuest = Boolean(
    user.is_guest ||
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

// GET /api/setup/status
router.get('/status', async (req, res) => {
  try {
    const storeRes = await pool.query('SELECT id, name, currency, setup_completed FROM stores ORDER BY id ASC LIMIT 1');
    const store = storeRes.rows[0];

    if (!store) {
      return res.json({ setup_required: false, store: null });
    }

    res.json({
      setup_required: false,
      store: {
        id: store.id,
        name: store.name,
        currency: store.currency,
      },
    });
  } catch (err) {
    console.error('Setup status check error:', err);
    res.status(500).json({ error: 'Database check failed' });
  }
});

// POST /api/setup/init
router.post('/init', async (req, res) => {
  const { store: storeData, owner: ownerData, staff } = req.body;

  if (!storeData?.name || !ownerData?.name) {
    return res.status(400).json({ error: 'Store name and owner name are required' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Security check: If setup has already been completed, only an existing admin may reconfigure
    const statusCheck = await client.query('SELECT setup_completed FROM stores WHERE setup_completed = true');
    const adminCheck = await client.query("SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = true");
    if (statusCheck.rows[0] && Number(adminCheck.rows[0].count) > 0) {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
      if (!token) {
        await client.query('ROLLBACK');
        return res.status(403).json({
          error: 'Setup has already been completed. Administrator credentials are required to reconfigure the store.',
        });
      }
      try {
        const payload = jwt.verify(token, JWT_SECRET);
        if (payload.role !== 'admin') {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Only administrators can reconfigure store settings.' });
        }
      } catch {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Invalid or expired administrator token' });
      }
    }

    // 1. Create or update store
    let storeId = 1;
    const existingStore = await client.query('SELECT id FROM stores ORDER BY id ASC LIMIT 1');
    if (existingStore.rows[0]) {
      storeId = existingStore.rows[0].id;
      await client.query(
        `UPDATE stores SET
           name = $1,
           phone = $2,
           address = $3,
           currency = $4,
           receipt_footer = $5,
           setup_completed = true
         WHERE id = $6`,
        [
          String(storeData.name).trim(),
          storeData.phone ? String(storeData.phone).trim() : null,
          storeData.address ? String(storeData.address).trim() : null,
          storeData.currency ? String(storeData.currency).trim() : 'XAF',
          storeData.receipt_footer ? String(storeData.receipt_footer).trim() : null,
          storeId,
        ]
      );
    } else {
      const insertedStore = await client.query(
        `INSERT INTO stores (name, phone, address, currency, receipt_footer, setup_completed)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING id`,
        [
          String(storeData.name).trim(),
          storeData.phone ? String(storeData.phone).trim() : null,
          storeData.address ? String(storeData.address).trim() : null,
          storeData.currency ? String(storeData.currency).trim() : 'XAF',
          storeData.receipt_footer ? String(storeData.receipt_footer).trim() : null,
        ]
      );
      storeId = insertedStore.rows[0].id;
    }

    // 2. Hash owner credentials.
    //
    // Onboarding no longer asks for a password — the Admin PIN replaces it. An
    // owner who set none previously got a hash of the literal 'admin123', which
    // meant every new store shipped with a working, guessable owner password
    // that nobody was told about and nobody could see to change. A passwordless
    // account now gets a hash of 32 random bytes instead: `password_hash` stays
    // NOT NULL as the schema requires, and no string a person could type will
    // ever compare equal to it. Such an owner signs in by PIN.
    const hasPassword = Boolean(ownerData.password && String(ownerData.password).trim().length > 0);
    const ownerPasswordPlain = hasPassword
      ? String(ownerData.password).trim()
      : crypto.randomBytes(32).toString('hex');
    const ownerPasswordHash = await bcrypt.hash(ownerPasswordPlain, 10);
    const ownerPinHash = ownerData.pin ? await bcrypt.hash(String(ownerData.pin), 10) : null;
    const ownerEmail = ownerData.email ? String(ownerData.email).trim().toLowerCase() : `admin@${storeData.name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'store'}.local`;
    const isPasswordless = !hasPassword;

    // Restore the built-in emergency accounts.
    //
    // This line used to DELETE admin@store.com whenever the owner chose a
    // different email — which is every real shop. It took out the one admin
    // entry the Emergency Login Credentials screen advertises, so completing
    // setup was exactly what broke emergency access, and the screen went on
    // printing a password that could no longer sign anyone in.
    //
    // The presets are re-asserted here instead, so a shop that already ran the
    // old setup gets its emergency admin back on the next save rather than
    // having to wait for a Hub restart to re-run schema.sql.
    await ensurePresetAccounts(client, storeId);

    // Upsert owner user
    const ownerRes = await client.query(
      `INSERT INTO users (store_id, name, email, password_hash, pin_hash, role, max_discount_percent, active, is_passwordless, pin_set_at)
       VALUES ($1, $2, $3, $4, $5, 'admin', 100, true, $6, CASE WHEN $5::text IS NULL THEN NULL ELSE now() END)
       ON CONFLICT (email) DO UPDATE SET
         name = EXCLUDED.name,
         password_hash = EXCLUDED.password_hash,
         -- Re-running setup without a PIN must not wipe one the owner already
         -- has; only an explicitly supplied PIN replaces it.
         pin_hash = COALESCE(EXCLUDED.pin_hash, users.pin_hash),
         pin_set_at = CASE WHEN EXCLUDED.pin_hash IS NULL THEN users.pin_set_at ELSE now() END,
         role = 'admin',
         max_discount_percent = 100,
         active = true,
         is_passwordless = EXCLUDED.is_passwordless
       RETURNING *`,
      [storeId, String(ownerData.name).trim(), ownerEmail, ownerPasswordHash, ownerPinHash, isPasswordless]
    );
    const owner = ownerRes.rows[0];

    // 3. Create staff members if provided or default presets
    const defaultPresets = [
      { name: 'Manager 1', email: 'manager1@store.com', role: 'manager', password: 'manager123', pin: '2221', max_discount_percent: 20 },
      { name: 'Manager 2', email: 'manager2@store.com', role: 'manager', password: 'manager123', pin: '2222', max_discount_percent: 20 },
      { name: 'Vendeur 1', email: 'vender1@store.com', role: 'seller', password: 'vender321', pin: '3211', max_discount_percent: 10 },
      { name: 'Vendeur 2', email: 'vender2@store.com', role: 'seller', password: 'vender321', pin: '3212', max_discount_percent: 10 },
      { name: 'Vendeur 3', email: 'vender3@store.com', role: 'seller', password: 'vender321', pin: '3213', max_discount_percent: 10 },
      { name: 'Vendeur 4', email: 'vender4@store.com', role: 'seller', password: 'vender321', pin: '3214', max_discount_percent: 10 },
      { name: 'Vendeur 5', email: 'vender5@store.com', role: 'seller', password: 'vender321', pin: '3215', max_discount_percent: 10 },
    ];

    // An omitted `staff` key means "give me the usual accounts" — the historic
    // behaviour, kept for older clients. An explicit array, empty included, is
    // taken literally: the redesigned wizard creates the store on step 1 with no
    // staff yet, and seeding seven preset accounts with shared passwords behind
    // the owner's back is not what "continue" meant.
    const staffToCreate = Array.isArray(staff) ? staff : defaultPresets;

    for (let i = 0; i < staffToCreate.length; i++) {
      const member = staffToCreate[i];
      if (!member?.name) continue;

      const staffRole = member.role === 'manager' ? 'manager' : 'seller';
      const staffEmail = member.email
        ? String(member.email).trim().toLowerCase()
        : `staff${i + 1}_${Date.now()}@store.local`;

      // Same reasoning as the owner: a staff member the setup screen never asked
      // a password for does not get a shared, well-known one.
      const staffPassword = member.password || crypto.randomBytes(32).toString('hex');
      const staffPasswordHash = await bcrypt.hash(String(staffPassword), 10);
      const staffPinHash = member.pin ? await bcrypt.hash(String(member.pin), 10) : null;
      const discount = Number(member.max_discount_percent) || (staffRole === 'manager' ? 20 : 10);

      await client.query(
        `INSERT INTO users (store_id, name, email, password_hash, pin_hash, role, max_discount_percent, active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true)
         ON CONFLICT (email) DO UPDATE SET
           name = EXCLUDED.name,
           password_hash = EXCLUDED.password_hash,
           pin_hash = EXCLUDED.pin_hash,
           role = EXCLUDED.role,
           max_discount_percent = EXCLUDED.max_discount_percent,
           active = true`,
        [storeId, String(member.name).trim(), staffEmail, staffPasswordHash, staffPinHash, staffRole, discount]
      );
    }

    await client.query('COMMIT');

    const payload = tokenPayload(owner);
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });

    const storeResFinal = await pool.query('SELECT * FROM stores WHERE id = $1', [storeId]);

    res.status(201).json({
      ok: true,
      token,
      user: payload,
      store: storeResFinal.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Setup initialization error:', err);
    res.status(500).json({ error: err.message || 'Store setup failed' });
  } finally {
    client.release();
  }
});

module.exports = router;
