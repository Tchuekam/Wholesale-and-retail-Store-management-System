/**
 * Whether a store has been claimed by its owner.
 *
 * A store is claimed once setup has completed, or once it has an active
 * administrator who is neither a built-in preset nor the placeholder guest
 * admin that `/auth/guest-session` creates for an unclaimed store. Guest
 * sessions, the setup wizard and the setup status all decide with this one
 * function, so they cannot disagree about whether a store is open.
 */

/** The placeholder admin row an unclaimed store hands out guest sessions for. */
const GUEST_ADMIN_SQL = `lower(email) = 'admin@store.local' AND name = 'Administrateur' AND is_passwordless AND pin_hash IS NULL AND google_sub IS NULL`;

const CLAIMED_ADMIN_SQL = `
  SELECT id FROM users
  WHERE store_id = $1
    AND role = 'admin'
    AND active = true
    AND NOT is_preset
    AND NOT (${GUEST_ADMIN_SQL})
  LIMIT 1`;

/**
 * @param {{ query: Function }} db
 * @param {{ id: number, setup_completed?: boolean } | null | undefined} store
 */
async function isStoreClaimed(db, store) {
  if (!store) return false;
  if (store.setup_completed === true) return true;
  const { rows } = await db.query(CLAIMED_ADMIN_SQL, [store.id]);
  return Boolean(rows[0]);
}

module.exports = { isStoreClaimed, GUEST_ADMIN_SQL };
