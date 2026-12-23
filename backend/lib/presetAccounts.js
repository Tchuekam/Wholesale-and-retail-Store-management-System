/**
 * Built-in accounts from earlier releases, and their retirement.
 *
 * Earlier versions seeded eight accounts (admin@store.com, manager1-2@store.com,
 * vender1-5@store.com) whose passwords and PINs were printed on the sign-in
 * screen of every installation and restored on every Hub boot. A credential that
 * every shop shares is not a credential: anyone who had seen one MAGIDA install
 * could open the admin area of any other. They are no longer created.
 *
 * Where they still exist, `retirePresetAccounts` takes them out of service:
 * the account is deactivated, its password is replaced with a value no input can
 * match, its PIN is cleared and its sessions are revoked. The row is kept, so
 * the sales, stock movements and audit history attributed to it stay intact, and
 * the owner can bring a staff account back from the Staff page by re-activating
 * it with a new PIN, which turns it into an ordinary account.
 *
 * A store is only touched once it has a real administrator who can still sign
 * in, by PIN or by a password of their own. Before that the store is unclaimed:
 * the guest session already opens it to whoever is at the till, and retiring the
 * only administrator it has would lock the shop out of its own data.
 */

/** Not a bcrypt hash, so `bcrypt.compare` returns false for every input. */
const RETIRED_PASSWORD_HASH = '!retired-preset';

/**
 * Retire built-in accounts in every store (storeId null) or in one store.
 * Idempotent: an account already retired is skipped. Writes one audit row per
 * account retired. Returns the retired user ids.
 */
const RETIRE_PRESETS_SQL = `
WITH retired AS (
  UPDATE users u SET
    active = false,
    password_hash = '${RETIRED_PASSWORD_HASH}',
    is_passwordless = true,
    pin_hash = NULL,
    pin_set_at = NULL,
    failed_pin_attempts = 0,
    pin_locked_until = NULL,
    token_version = COALESCE(u.token_version, 1) + 1
  WHERE u.is_preset
    AND u.password_hash <> '${RETIRED_PASSWORD_HASH}'
    AND ($1::int IS NULL OR u.store_id = $1::int)
    AND EXISTS (
      SELECT 1 FROM users a
      WHERE a.store_id = u.store_id
        AND a.role = 'admin'
        AND a.active
        AND NOT a.is_preset
        AND (a.pin_hash IS NOT NULL OR NOT a.is_passwordless OR a.google_sub IS NOT NULL)
    )
  RETURNING u.id, u.store_id, u.email, u.role
)
INSERT INTO audit_logs (store_id, user_id, action, details)
SELECT store_id, id, 'preset_account_retired', jsonb_build_object('email', email, 'role', role)
FROM retired
RETURNING user_id`;

/**
 * @param {{ query: Function }} db  a pg Pool or a client inside a transaction
 * @param {number|null} storeId     limit to one store, or null for all stores
 * @returns {Promise<number[]>}     ids of the accounts retired by this call
 */
async function retirePresetAccounts(db, storeId = null) {
  const { rows } = await db.query(RETIRE_PRESETS_SQL, [storeId ?? null]);
  return rows.map((r) => r.user_id);
}

/**
 * Stores that still have active built-in accounts, i.e. stores with no
 * administrator able to sign in. Reported at boot so the operator knows why the
 * accounts are still there and what retires them.
 */
async function findStoresWithActivePresets(db) {
  const { rows } = await db.query(
    `SELECT store_id, COUNT(*)::int AS count
     FROM users
     WHERE is_preset AND active AND password_hash <> '${RETIRED_PASSWORD_HASH}'
     GROUP BY store_id
     ORDER BY store_id`
  );
  return rows;
}

module.exports = { RETIRED_PASSWORD_HASH, retirePresetAccounts, findStoresWithActivePresets };
