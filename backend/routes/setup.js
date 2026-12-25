const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const pool = require('../db');
const { verifyAccessToken, signUserToken } = require('../middleware/auth');
const { retirePresetAccounts } = require('../lib/presetAccounts');
const { isStoreClaimed, GUEST_ADMIN_SQL } = require('../lib/storeClaim');
const { pinProblem } = require('../lib/pinPolicy');
const { wrapRouter } = require('../middleware/asyncHandler');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const setupInitLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many setup attempts. Please wait a few minutes before trying again.',
});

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
    has_google: Boolean(user.google_sub || user.has_google),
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

    const isClaimed = await isStoreClaimed(pool, store);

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

function conflict(res, message) {
  return res.status(409).json({ error: message });
}

// POST /api/setup/init
//
// Configures the Hub's store (the first store) and its owner, and optionally
// creates staff. Until the store is claimed this is open, because it is how a
// new shop gets its first administrator. Once it is claimed, only an
// administrator of that same store may run it again.
//
// Every write is scoped to that store. Emails are unique across the whole
// database, so an upsert keyed on email alone would let this route overwrite an
// account that belongs to a different store; a conflicting email in another
// store, or one held by an account this route must not repurpose, is a 409.
router.post('/init', setupInitLimiter, async (req, res) => {
  const { store: storeData, owner: ownerData, staff } = req.body || {};

  if (!storeData?.name || !String(storeData.name).trim() || !ownerData?.name || !String(ownerData.name).trim()) {
    return res.status(400).json({ error: 'Store name and owner name are required' });
  }

  if (ownerData.pin && pinProblem(ownerData.pin)) {
    return res.status(400).json({ error: `Owner PIN: ${pinProblem(ownerData.pin)}` });
  }
  if (staff !== undefined && !Array.isArray(staff)) {
    return res.status(400).json({ error: 'staff must be a list' });
  }
  if (Array.isArray(staff) && staff.length > 100) {
    return res.status(400).json({ error: 'Too many staff members in one request' });
  }

  const hasPassword = Boolean(ownerData.password && String(ownerData.password).trim().length > 0);
  if (hasPassword && String(ownerData.password).trim().length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }
  const ownerEmail = ownerData.email
    ? String(ownerData.email).trim().toLowerCase()
    : `admin@${String(storeData.name).toLowerCase().replace(/[^a-z0-9]/g, '') || 'store'}.local`;
  // The wizard asks for an "email or username", and sign-in matches either
  // against this column, so a plain username is accepted as typed.
  if (ownerEmail.length < 2 || ownerEmail.length > 254 || /\s/.test(ownerEmail)) {
    return res.status(400).json({ error: 'Please provide a valid owner email or username' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Serialise concurrent setup runs: two first-run requests racing each other
    // must not both see an unclaimed store.
    const existingStore = await client.query(
      'SELECT id, setup_completed FROM stores ORDER BY id ASC LIMIT 1 FOR UPDATE'
    );
    const targetStore = existingStore.rows[0] || null;
    const wasClaimed = await isStoreClaimed(client, targetStore);

    let authenticatedAdmin = null;
    if (wasClaimed) {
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
      // An administrator of some other store on a multi-store server is not an
      // administrator of this one.
      if (verified.user.role !== 'admin' || Number(verified.user.store_id) !== Number(targetStore.id)) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Only administrators of this store can reconfigure it.' });
      }
      authenticatedAdmin = verified.user;
    }

    const storeValues = [
      String(storeData.name).trim().slice(0, 120),
      storeData.phone ? String(storeData.phone).trim().slice(0, 40) : null,
      storeData.address ? String(storeData.address).trim().slice(0, 240) : null,
      storeData.currency ? String(storeData.currency).trim().slice(0, 10) : 'XAF',
      storeData.receipt_footer ? String(storeData.receipt_footer).trim().slice(0, 300) : null,
    ];

    // 1. Create or update the store.
    let storeId;
    if (targetStore) {
      storeId = targetStore.id;
      await client.query(
        `UPDATE stores SET
           name = $1, phone = $2, address = $3, currency = $4, receipt_footer = $5,
           setup_completed = true
         WHERE id = $6`,
        [...storeValues, storeId]
      );
    } else {
      const insertedStore = await client.query(
        `INSERT INTO stores (name, phone, address, currency, receipt_footer, setup_completed)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING id`,
        storeValues
      );
      storeId = insertedStore.rows[0].id;
    }

    // 2. Owner credentials.
    //
    // Onboarding asks for an Admin PIN, not a password. A passwordless owner gets
    // a hash of 32 random bytes: `password_hash` stays NOT NULL as the schema
    // requires, and no string a person could type will ever match it.
    const ownerPasswordPlain = hasPassword ? String(ownerData.password).trim() : crypto.randomBytes(32).toString('hex');
    const ownerPasswordHash = await bcrypt.hash(ownerPasswordPlain, 10);
    const ownerPinHash = ownerData.pin ? await bcrypt.hash(String(ownerData.pin).trim(), 10) : null;
    const isPasswordless = !hasPassword;
    const ownerName = String(ownerData.name).trim().slice(0, 120);

    // The owner's email may only name the owner themselves or an admin row of
    // this store (the guest placeholder, on a first claim).
    const emailTaken = await client.query('SELECT id, store_id, role FROM users WHERE lower(email) = lower($1)', [
      ownerEmail,
    ]);
    const holder = emailTaken.rows[0];
    const isSelf = Boolean(holder && authenticatedAdmin && holder.id === authenticatedAdmin.id);
    if (holder && !isSelf && (Number(holder.store_id) !== Number(storeId) || holder.role !== 'admin')) {
      await client.query('ROLLBACK');
      return conflict(res, 'This email is already in use by another account');
    }

    let owner = null;
    if (authenticatedAdmin?.id) {
      const updatedOwnerRes = await client.query(
        `UPDATE users SET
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
         WHERE id = $1 AND store_id = $2
         RETURNING *`,
        [authenticatedAdmin.id, storeId, ownerName, ownerEmail, ownerPasswordHash, ownerPinHash, isPasswordless]
      );
      owner = updatedOwnerRes.rows[0] || null;
    }

    if (!owner) {
      // First claim of an unclaimed store, or a re-run whose token belonged to a
      // built-in account. The upsert only ever adopts an admin row of this same
      // store (the guest placeholder, typically); the check above has already
      // turned every other conflict into a 409.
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
         WHERE users.store_id = EXCLUDED.store_id AND users.role = 'admin'
         RETURNING *`,
        [storeId, ownerName, ownerEmail, ownerPasswordHash, ownerPinHash, isPasswordless]
      );
      owner = ownerRes.rows[0];
      if (!owner) {
        await client.query('ROLLBACK');
        return conflict(res, 'This email is already in use by another account');
      }
    }

    // Ensure the owner holds an admin membership row for multi-store switching.
    await client.query(
      `INSERT INTO store_memberships (user_id, store_id, role)
       VALUES ($1, $2, 'admin')
       ON CONFLICT (user_id, store_id) DO UPDATE SET role = 'admin'`,
      [owner.id, storeId]
    );

    if (!wasClaimed) {
      // Claiming the store ends every session that was opened while it was
      // unclaimed. Guest sessions are minted for anyone who asks, so a guest
      // token from before setup must not survive as an administrator session
      // afterwards: rotate the owner's token version (this response carries the
      // owner a fresh token) and retire any placeholder guest admin left over.
      const rotated = await client.query(
        'UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = $1 RETURNING token_version',
        [owner.id]
      );
      owner.token_version = rotated.rows[0].token_version;
      await client.query(
        `UPDATE users SET active = false, token_version = COALESCE(token_version, 1) + 1
         WHERE store_id = $1 AND id <> $2 AND role = 'admin' AND ${GUEST_ADMIN_SQL}`,
        [storeId, owner.id]
      );
    } else if (hasPassword || Boolean(ownerPinHash)) {
      // Re-configuring credentials on an already-claimed store rotates token_version
      // so any previously issued sessions are invalidated immediately.
      const rotated = await client.query(
        'UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = $1 RETURNING token_version',
        [owner.id]
      );
      owner.token_version = rotated.rows[0].token_version;
    }

    // 3. Staff. Only what the request lists: setup no longer creates accounts the
    //    owner did not ask for.
    const staffToCreate = Array.isArray(staff) ? staff : [];
    for (let i = 0; i < staffToCreate.length; i++) {
      const member = staffToCreate[i];
      if (!member?.name || !String(member.name).trim()) continue;

      const staffRole = member.role === 'manager' ? 'manager' : 'seller';
      const staffName = String(member.name).trim().slice(0, 120);
      const hasStaffPassword = Boolean(member.password && String(member.password).trim().length > 0);
      if (hasStaffPassword && String(member.password).trim().length < 6) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Password for ${staffName} must be at least 6 characters` });
      }
      const staffPassword = hasStaffPassword ? String(member.password) : crypto.randomBytes(32).toString('hex');
      const staffPasswordHash = await bcrypt.hash(staffPassword, 10);
      const cleanPin = member.pin ? String(member.pin).trim() : '';
      if (cleanPin && pinProblem(cleanPin)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `PIN for ${staffName}: ${pinProblem(cleanPin)}` });
      }
      const staffPinHash = cleanPin ? await bcrypt.hash(cleanPin, 10) : null;
      const discount = Math.min(
        100,
        Math.max(0, Number(member.max_discount_percent) || (staffRole === 'manager' ? 20 : 10))
      );

      let staffEmail = member.email ? String(member.email).trim().toLowerCase() : null;
      if (staffEmail && (staffEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(staffEmail))) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Email for ${staffName} is not valid` });
      }
      if (!staffEmail) {
        // The wizard sends cashiers without an email. Running setup again (a
        // retry after a timeout, or going back a step) must update the cashier
        // it already created rather than add a second one with the same name.
        const existing = await client.query(
          `SELECT email FROM users
           WHERE store_id = $1 AND role = $2 AND lower(name) = lower($3) AND email LIKE 'staff%@store.local'
           ORDER BY id ASC LIMIT 1`,
          [storeId, staffRole, staffName]
        );
        staffEmail = existing.rows[0]?.email || `staff_${storeId}_${crypto.randomBytes(6).toString('hex')}@store.local`;
      }

      const upserted = await client.query(
        `INSERT INTO users (store_id, name, email, password_hash, pin_hash, pin_set_at, role, max_discount_percent, active, is_passwordless, is_preset)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::text IS NULL THEN NULL ELSE now() END, $6, $7, true, $8, false)
         ON CONFLICT (email) DO UPDATE SET
           name = EXCLUDED.name,
           password_hash = CASE WHEN NOT EXCLUDED.is_passwordless THEN EXCLUDED.password_hash ELSE users.password_hash END,
           is_passwordless = CASE WHEN NOT EXCLUDED.is_passwordless THEN false ELSE users.is_passwordless END,
           pin_hash = COALESCE(EXCLUDED.pin_hash, users.pin_hash),
           pin_set_at = CASE WHEN EXCLUDED.pin_hash IS NULL THEN users.pin_set_at ELSE now() END,
           role = EXCLUDED.role,
           max_discount_percent = EXCLUDED.max_discount_percent,
           active = true,
           is_preset = false,
           -- A changed credential ends the sessions opened with the old one.
           token_version = CASE
             WHEN EXCLUDED.pin_hash IS NOT NULL OR NOT EXCLUDED.is_passwordless
               THEN COALESCE(users.token_version, 1) + 1
             ELSE users.token_version
           END
         WHERE users.store_id = EXCLUDED.store_id AND users.role <> 'admin'
         RETURNING id`,
        [storeId, staffName, staffEmail, staffPasswordHash, staffPinHash, staffRole, discount, !hasStaffPassword]
      );
      if (!upserted.rows[0]) {
        await client.query('ROLLBACK');
        return conflict(res, `The email ${staffEmail} is already in use by another account`);
      }
      if (staffRole === 'manager') {
        await client.query(
          `INSERT INTO store_memberships (user_id, store_id, role)
           VALUES ($1, $2, 'manager')
           ON CONFLICT (user_id, store_id) DO UPDATE SET role = 'manager'`,
          [upserted.rows[0].id, storeId]
        );
      }
    }

    // A store with an owner who can sign in has no use for the built-in
    // accounts earlier releases shipped with published credentials.
    await retirePresetAccounts(client, storeId);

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
    if (err.code === '23505') {
      return conflict(res, 'This email is already in use by another account');
    }
    console.error('Setup initialization error:', err);
    res.status(500).json({ error: 'Store setup failed' });
  } finally {
    client.release();
  }
});

module.exports = wrapRouter(router);
