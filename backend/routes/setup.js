const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const pool = require('../db');
const { verifyAccessToken, signUserToken } = require('../middleware/auth');
const { ensurePresetAccounts } = require('../lib/presetAccounts');
const { wrapRouter } = require('../middleware/asyncHandler');

const router = express.Router();

function tokenPayload(user) {
  // "Guest" means nobody has claimed this store yet, not "has no password".
  // Onboarding no longer asks for a password, so `is_passwordless` is now the
  // normal state for a real owner who set an Admin PIN and typed their own name
  // — flagging them as a guest put the "claim your account" banner in front of
  // someone who had just finished doing exactly that.
  const isGuest =
    user.is_guest === false
      ? false
      : Boolean(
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
      return res.json({ setup_required: false, setup_completed: false, guest_allowed: true, store: null });
    }

    const claimedAdminRes = await pool.query(
      `SELECT id FROM users
       WHERE store_id = $1
         AND role = 'admin'
         AND active = true
         AND NOT is_preset
         AND (
           lower(email) <> 'admin@store.local'
           OR name <> 'Administrateur'
           OR NOT is_passwordless
           OR pin_hash IS NOT NULL
         )
       LIMIT 1`,
      [store.id]
    );
    const isClaimed = Boolean(store.setup_completed === true || claimedAdminRes.rows[0]);

    res.json({
      setup_required: false,
      setup_completed: isClaimed,
      guest_allowed: !isClaimed,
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

  if (!storeData?.name || !String(storeData.name).trim() || !ownerData?.name || !String(ownerData.name).trim()) {
    return res.status(400).json({ error: 'Store name and owner name are required' });
  }

  if (ownerData.pin && !/^\d{4,8}$/.test(String(ownerData.pin).trim())) {
    return res.status(400).json({ error: 'Owner PIN must be 4 to 8 digits' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Security check: If setup has already been completed, only a verified active admin may reconfigure
    let authenticatedAdmin = null;
    const statusCheck = await client.query('SELECT setup_completed FROM stores WHERE setup_completed = true');
    const adminCheck = await client.query("SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = true");
    if (statusCheck.rows[0] && Number(adminCheck.rows[0].count) > 0) {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
      if (!token) {
        await client.query('ROLLBACK');
        return res.status(403).json({
          error: 'Setup has already been completed. Administrator credentials are required to reconfigure the store.',
        });
      }
      const verified = await verifyAccessToken(token, client);
      if (!verified.ok) {
        await client.query('ROLLBACK');
        return res.status(verified.status === 403 ? 403 : 401).json({
          error: verified.status === 401 ? 'Invalid or expired administrator token' : verified.error,
        });
      }
      if (verified.user.role !== 'admin') {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Only administrators can reconfigure store settings.' });
      }
      authenticatedAdmin = verified.user;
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
          String(storeData.name).trim().slice(0, 120),
          storeData.phone ? String(storeData.phone).trim().slice(0, 40) : null,
          storeData.address ? String(storeData.address).trim().slice(0, 240) : null,
          storeData.currency ? String(storeData.currency).trim().slice(0, 10) : 'XAF',
          storeData.receipt_footer ? String(storeData.receipt_footer).trim().slice(0, 300) : null,
          storeId,
        ]
      );
    } else {
      const insertedStore = await client.query(
        `INSERT INTO stores (name, phone, address, currency, receipt_footer, setup_completed)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING id`,
        [
          String(storeData.name).trim().slice(0, 120),
          storeData.phone ? String(storeData.phone).trim().slice(0, 40) : null,
          storeData.address ? String(storeData.address).trim().slice(0, 240) : null,
          storeData.currency ? String(storeData.currency).trim().slice(0, 10) : 'XAF',
          storeData.receipt_footer ? String(storeData.receipt_footer).trim().slice(0, 300) : null,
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
    if (hasPassword && String(ownerData.password).trim().length < 6) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    const ownerPasswordPlain = hasPassword
      ? String(ownerData.password).trim()
      : crypto.randomBytes(32).toString('hex');
    const ownerPasswordHash = await bcrypt.hash(ownerPasswordPlain, 10);
    const ownerPinHash = ownerData.pin ? await bcrypt.hash(String(ownerData.pin).trim(), 10) : null;
    const ownerEmail = ownerData.email
      ? String(ownerData.email).trim().toLowerCase()
      : `admin@${storeData.name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'store'}.local`;
    const isPasswordless = !hasPassword;

    // Restore the built-in emergency accounts.
    await ensurePresetAccounts(client, storeId);

    // Upsert owner user (explicitly setting is_preset = false so the owner is never overwritten on boot)
    let owner = null;
    if (authenticatedAdmin?.id) {
      const existingAdminRes = await client.query('SELECT id, email, is_preset FROM users WHERE id = $1', [
        authenticatedAdmin.id,
      ]);
      const existingAdmin = existingAdminRes.rows[0];
      if (existingAdmin && !existingAdmin.is_preset) {
        if (ownerEmail !== String(existingAdmin.email || '').toLowerCase()) {
          const emailTaken = await client.query('SELECT id FROM users WHERE lower(email) = lower($1) AND id <> $2', [
            ownerEmail,
            existingAdmin.id,
          ]);
          if (emailTaken.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'This email is already in use by another account' });
          }
        }
        const updatedOwnerRes = await client.query(
          `UPDATE users SET
             store_id = $2,
             name = $3,
             email = $4,
             password_hash = CASE WHEN NOT $7::boolean THEN $5 ELSE users.password_hash END,
             pin_hash = COALESCE($6, users.pin_hash),
             pin_set_at = CASE WHEN $6::text IS NULL THEN users.pin_set_at ELSE now() END,
             role = 'admin',
             max_discount_percent = 100,
             active = true,
             is_preset = false,
             is_passwordless = CASE WHEN NOT $7::boolean THEN false ELSE users.is_passwordless END
           WHERE id = $1
           RETURNING *`,
          [
            existingAdmin.id,
            storeId,
            String(ownerData.name).trim().slice(0, 120),
            ownerEmail,
            ownerPasswordHash,
            ownerPinHash,
            isPasswordless,
          ]
        );
        owner = updatedOwnerRes.rows[0] || null;
      }
    }

    if (!owner) {
      const ownerRes = await client.query(
        `INSERT INTO users (store_id, name, email, password_hash, pin_hash, role, max_discount_percent, active, is_passwordless, is_preset, pin_set_at)
         VALUES ($1, $2, $3, $4, $5, 'admin', 100, true, $6, false, CASE WHEN $5::text IS NULL THEN NULL ELSE now() END)
         ON CONFLICT (email) DO UPDATE SET
           name = EXCLUDED.name,
           password_hash = CASE WHEN NOT EXCLUDED.is_passwordless THEN EXCLUDED.password_hash ELSE users.password_hash END,
           -- Re-running setup without a PIN must not wipe one the owner already
           -- has; only an explicitly supplied PIN replaces it.
           pin_hash = COALESCE(EXCLUDED.pin_hash, users.pin_hash),
           pin_set_at = CASE WHEN EXCLUDED.pin_hash IS NULL THEN users.pin_set_at ELSE now() END,
           role = 'admin',
           max_discount_percent = 100,
           active = true,
           is_preset = false,
           is_passwordless = CASE WHEN NOT EXCLUDED.is_passwordless THEN false ELSE users.is_passwordless END
         RETURNING *`,
        [storeId, String(ownerData.name).trim().slice(0, 120), ownerEmail, ownerPasswordHash, ownerPinHash, isPasswordless]
      );
      owner = ownerRes.rows[0];
    }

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
      if (!member?.name || !String(member.name).trim()) continue;

      const staffRole = member.role === 'manager' ? 'manager' : 'seller';
      const staffEmail = member.email
        ? String(member.email).trim().toLowerCase()
        : `staff${i + 1}_${Date.now()}_${i}@store.local`;

      // Same reasoning as the owner: a staff member the setup screen never asked
      // a password for does not get a shared, well-known one.
      const hasStaffPassword = Boolean(member.password && String(member.password).trim().length > 0);
      const staffPassword = hasStaffPassword ? String(member.password) : crypto.randomBytes(32).toString('hex');
      const staffPasswordHash = await bcrypt.hash(staffPassword, 10);
      const cleanPin = member.pin ? String(member.pin).trim() : '';
      const staffPinHash = cleanPin && /^\d{4,8}$/.test(cleanPin) ? await bcrypt.hash(cleanPin, 10) : null;
      const discount = Math.min(100, Math.max(0, Number(member.max_discount_percent) || (staffRole === 'manager' ? 20 : 10)));

      await client.query(
        `INSERT INTO users (store_id, name, email, password_hash, pin_hash, pin_set_at, role, max_discount_percent, active, is_passwordless, is_preset)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::text IS NULL THEN NULL ELSE now() END, $6, $7, true, $8, false)
         ON CONFLICT (email) DO UPDATE SET
           name = EXCLUDED.name,
           password_hash = EXCLUDED.password_hash,
           pin_hash = COALESCE(EXCLUDED.pin_hash, users.pin_hash),
           pin_set_at = CASE WHEN EXCLUDED.pin_hash IS NULL THEN users.pin_set_at ELSE now() END,
           role = EXCLUDED.role,
           max_discount_percent = EXCLUDED.max_discount_percent,
           active = true,
           is_passwordless = EXCLUDED.is_passwordless`,
        [storeId, String(member.name).trim().slice(0, 120), staffEmail, staffPasswordHash, staffPinHash, staffRole, discount, !hasStaffPassword]
      );
    }

    await client.query('COMMIT');

    const payload = tokenPayload({ ...owner, is_guest: false });
    const token = signUserToken(payload, { tokenVersion: owner.token_version, expiresIn: '30d' });

    const storeResFinal = await client.query(
      'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
      [storeId]
    );

    res.status(201).json({
      ok: true,
      token,
      user: payload,
      store: storeResFinal.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Setup initialization error:', err);
    res.status(500).json({ error: 'Store setup failed' });
  } finally {
    client.release();
  }
});

module.exports = wrapRouter(router);
