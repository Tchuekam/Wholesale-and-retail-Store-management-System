#!/usr/bin/env node
/**
 * Restore administrator access to a store from the machine that runs the Hub.
 *
 * This replaces the "emergency credentials" earlier releases printed on every
 * sign-in screen. Recovery now needs what an attacker at the till does not
 * have: a shell on the Hub machine (or `railway run` on a cloud deployment),
 * which is the same access needed to read the database directly.
 *
 * Usage:
 *   node scripts/reset-admin-access.js --list
 *   node scripts/reset-admin-access.js --pin 4821 [--email owner@shop.cm] [--store 1]
 *   node scripts/reset-admin-access.js --password 'new secret' [--email owner@shop.cm] [--store 1]
 *
 * Without --email it resets the store's oldest active administrator. The
 * account's existing sessions are revoked and the action is written to the
 * store's audit log. Reads DATABASE_URL from the environment or backend/.env.
 */
const bcrypt = require('bcryptjs');
const pool = require('../db');
const { retirePresetAccounts } = require('../lib/presetAccounts');

const { pinProblem } = require('../lib/pinPolicy');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

function usage(message) {
  if (message) console.error(`Error: ${message}\n`);
  console.error(
    [
      'Usage:',
      '  node scripts/reset-admin-access.js --list',
      '  node scripts/reset-admin-access.js --pin <4-8 digits> [--email <admin email>] [--store <id>]',
      '  node scripts/reset-admin-access.js --password <6+ chars> [--email <admin email>] [--store <id>]',
    ].join('\n')
  );
  process.exitCode = 2;
}

async function listAdmins() {
  const { rows } = await pool.query(
    `SELECT u.id, u.store_id, s.name AS store_name, u.name, u.email, u.active,
            (u.pin_hash IS NOT NULL) AS has_pin, NOT u.is_passwordless AS has_password, u.is_preset
     FROM users u LEFT JOIN stores s ON s.id = u.store_id
     WHERE u.role = 'admin'
     ORDER BY u.store_id, u.id`
  );
  if (rows.length === 0) {
    console.log('No administrator accounts found.');
    return;
  }
  for (const r of rows) {
    const flags = [
      r.active ? 'active' : 'inactive',
      r.has_pin ? 'PIN' : 'no PIN',
      r.has_password ? 'password' : 'no password',
      r.is_preset ? 'built-in' : null,
    ]
      .filter(Boolean)
      .join(', ');
    console.log(`store ${r.store_id} (${r.store_name || 'unnamed'})  #${r.id}  ${r.name} <${r.email}>  [${flags}]`);
  }
}

async function resetAccess({ email, storeId, pin, password }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const params = [];
    const where = ["role = 'admin'", 'NOT is_preset'];
    if (email) {
      params.push(String(email).trim().toLowerCase());
      where.push(`lower(email) = $${params.length}`);
    }
    if (storeId) {
      params.push(storeId);
      where.push(`store_id = $${params.length}`);
    }
    const { rows } = await client.query(
      `SELECT id, store_id, name, email FROM users WHERE ${where.join(' AND ')}
       ORDER BY active DESC, id ASC LIMIT 2`,
      params
    );
    if (rows.length === 0) {
      throw new Error('No matching administrator. Run with --list to see the accounts.');
    }
    if (!email && !storeId && rows.length > 1) {
      // Several stores share this database: refuse to guess which one.
      const stores = await client.query("SELECT COUNT(DISTINCT store_id)::int AS n FROM users WHERE role = 'admin'");
      if (stores.rows[0].n > 1) {
        throw new Error('This database holds several stores. Pass --store <id> or --email <admin email>.');
      }
    }
    const admin = rows[0];

    const pinHash = pin ? await bcrypt.hash(pin, 10) : null;
    const passwordHash = password ? await bcrypt.hash(password, 10) : null;

    await client.query(
      `UPDATE users SET
         active = true,
         pin_hash = COALESCE($2, pin_hash),
         pin_set_at = CASE WHEN $2::text IS NULL THEN pin_set_at ELSE now() END,
         failed_pin_attempts = 0,
         pin_locked_until = NULL,
         password_hash = COALESCE($3, password_hash),
         is_passwordless = CASE WHEN $3::text IS NULL THEN is_passwordless ELSE false END,
         token_version = COALESCE(token_version, 1) + 1
       WHERE id = $1`,
      [admin.id, pinHash, passwordHash]
    );
    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details)
       VALUES ($1, $2, 'admin_access_reset_from_hub', $3)`,
      [admin.store_id, admin.id, JSON.stringify({ pin: Boolean(pin), password: Boolean(password) })]
    );
    await retirePresetAccounts(client, admin.store_id);
    await client.query('COMMIT');

    console.log(
      `Access restored for ${admin.name} <${admin.email}> (store ${admin.store_id}). ` +
        `Sign in with the new ${pin ? 'PIN' : 'password'}; existing sessions were signed out.`
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) return listAdmins();

  const pin = typeof args.pin === 'string' ? args.pin.trim() : null;
  const password = typeof args.password === 'string' ? args.password : null;
  if (!pin && !password) return usage('pass --pin or --password (or --list).');
  if (pin && pinProblem(pin)) return usage(pinProblem(pin));
  if (password && password.trim().length < 6) return usage('the password must be at least 6 characters.');

  let storeId = null;
  if (args.store !== undefined) {
    storeId = Number(args.store);
    if (!Number.isInteger(storeId) || storeId <= 0) return usage('--store must be a store id.');
  }
  const email = typeof args.email === 'string' ? args.email : null;

  return resetAccess({ email, storeId, pin, password });
}

main()
  .catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
