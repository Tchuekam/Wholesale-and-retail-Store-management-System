/**
 * The eight built-in emergency accounts.
 *
 * These are exactly the credentials the Emergency Login Credentials screen
 * prints, so they are only useful if the rows really exist on the Hub with
 * really these hashes. `backend/schema.sql` seeds them on every boot; this
 * module exists so the setup route can restore them immediately, without the
 * shop having to restart the Hub to get its emergency access back.
 *
 * Keep in step with the seed block in backend/schema.sql and with
 * PRESET_STAFF_ACCOUNTS in frontend/src/lib/offlineAuth.ts, which is the same
 * list again for the offline path. All three must agree or the screen lies.
 *
 * The hashes are bcrypt of the plaintext shown on that screen. They are checked
 * in deliberately: a credential a shop is *told* to use in an emergency is not a
 * secret, and generating them at install time would mean the screen could not
 * print them.
 */

/** Plaintext is documented here only because the app displays it to the user. */
const PRESET_ACCOUNTS = [
  {
    name: 'Admin Store',
    email: 'admin@store.com',
    role: 'admin',
    max_discount_percent: 100,
    password: 'admin123',
    pin: '1234',
    password_hash: '$2a$10$K/gAFa46jrhI0bQV5iwwU.HYeUBhct/5FRl5AfLThDJ0Q5/K.497y',
    pin_hash: '$2a$10$W9VhgbWsYMfboqbxvZz.9.0wLfyA4jJ4TFNAv0M.IukWA9dhEqaS6',
  },
  {
    name: 'Manager 1',
    email: 'manager1@store.com',
    role: 'manager',
    max_discount_percent: 20,
    password: 'manager123',
    pin: '2221',
    password_hash: '$2a$10$VmycC9mrsVyRbDxE6JEAx.Qud.WCOSLPNP0Ndoxyyv48zoXH4PYvy',
    pin_hash: '$2a$10$r2c7kiRZTT1oW0A9eS08T.qvrLtwiMVQgUh6w6DaPdaQ2jMyj6QNm',
  },
  {
    name: 'Manager 2',
    email: 'manager2@store.com',
    role: 'manager',
    max_discount_percent: 20,
    password: 'manager123',
    pin: '2222',
    password_hash: '$2a$10$VmycC9mrsVyRbDxE6JEAx.Qud.WCOSLPNP0Ndoxyyv48zoXH4PYvy',
    pin_hash: '$2a$10$LHzRw9PqFoYbKm3LAw6cf.ZB83oyMSYRPAIJgB64yMxifh6wGwzs6',
  },
  {
    name: 'Vendeur 1',
    email: 'vender1@store.com',
    role: 'seller',
    max_discount_percent: 10,
    password: 'vender321',
    pin: '3211',
    password_hash: '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG',
    pin_hash: '$2a$10$8Ld0WpedJW4SuMYv6d2tRuFp9NzbjQIy5r2o56MC1bVerKLA8lcNC',
  },
  {
    name: 'Vendeur 2',
    email: 'vender2@store.com',
    role: 'seller',
    max_discount_percent: 10,
    password: 'vender321',
    pin: '3212',
    password_hash: '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG',
    pin_hash: '$2a$10$P/enpvlqhsWF1Q2HKX2TeusJMSEqscmjMucKZMutmWrbUEGEzU8Ii',
  },
  {
    name: 'Vendeur 3',
    email: 'vender3@store.com',
    role: 'seller',
    max_discount_percent: 10,
    password: 'vender321',
    pin: '3213',
    password_hash: '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG',
    pin_hash: '$2a$10$.74vOUfwNnfNtSkuG8czu.KwhFEveAfgIh8WHmL7j4twM5M8oNj.K',
  },
  {
    name: 'Vendeur 4',
    email: 'vender4@store.com',
    role: 'seller',
    max_discount_percent: 10,
    password: 'vender321',
    pin: '3214',
    password_hash: '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG',
    pin_hash: '$2a$10$NglrMMG2EJ9q/FpvpVwC5ejnd3gklVixdY5xjpjt7JblFnYD20eEq',
  },
  {
    name: 'Vendeur 5',
    email: 'vender5@store.com',
    role: 'seller',
    max_discount_percent: 10,
    password: 'vender321',
    pin: '3215',
    password_hash: '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG',
    pin_hash: '$2a$10$HM.Qv1kTLUiEP51fEvzwTeLj0VYeDHMfNqaY.sHeZwM4Dmdbgqv76',
  },
];

const PRESET_EMAILS = PRESET_ACCOUNTS.map((a) => a.email);

/**
 * Create or restore the preset accounts for `storeId`.
 *
 * Idempotent, and safe to run against a store that already has real staff: the
 * ON CONFLICT arm only fires `WHERE users.is_preset`, so an owner who registered
 * as one of these email addresses keeps their own password and their own role.
 * They are simply not a preset, and the emergency entry for that one address
 * does not exist for that shop.
 *
 * @param {import('pg').PoolClient | import('pg').Pool} client
 * @param {number} storeId
 */
async function ensurePresetAccounts(client, storeId) {
  for (const account of PRESET_ACCOUNTS) {
    await client.query(
      `INSERT INTO users
         (store_id, name, email, password_hash, pin_hash, role, max_discount_percent, active, is_passwordless, is_preset, pin_set_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true, false, true, now())
       ON CONFLICT (email) DO UPDATE SET
         store_id = EXCLUDED.store_id,
         name = EXCLUDED.name,
         password_hash = EXCLUDED.password_hash,
         pin_hash = EXCLUDED.pin_hash,
         role = EXCLUDED.role,
         max_discount_percent = EXCLUDED.max_discount_percent,
         active = true,
         is_passwordless = false,
         failed_pin_attempts = 0,
         pin_locked_until = NULL
       WHERE users.is_preset`,
      [
        storeId,
        account.name,
        account.email,
        account.password_hash,
        account.pin_hash,
        account.role,
        account.max_discount_percent,
      ]
    );
  }
}

module.exports = { PRESET_ACCOUNTS, PRESET_EMAILS, ensurePresetAccounts };
