/**
 * Stored credential encryption: key changes must never silently break payments.
 *
 *   node test-credential-encryption.mjs                 # key-ring checks only
 *   DATABASE_URL=postgresql://... node test-credential-encryption.mjs
 *
 * With DATABASE_URL it also creates (and drops) its own database to check the
 * startup re-encryption pass in lib/credentialRotation.js. The user in
 * DATABASE_URL must be allowed to CREATE DATABASE.
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const KEYS = ['JWT_SECRET', 'CREDENTIALS_ENCRYPTION_KEY', 'AI_CREDENTIALS_ENCRYPTION_KEY', 'CREDENTIALS_ENCRYPTION_KEY_PREVIOUS'];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
function setKeys(values) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, values);
}

// Switch to a private database BEFORE loading anything: lib/cryptoSecrets.js
// pulls in middleware/auth.js, which opens the shared pool from DATABASE_URL.
const sourceUrl = process.env.DATABASE_URL || '';
let dbName = null;
let adminQuery = null;
if (sourceUrl) {
  const { Client } = require('pg');
  dbName = `magida_cred_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  adminQuery = async (sql) => {
    const c = new Client({ connectionString: sourceUrl });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  await adminQuery(`CREATE DATABASE ${dbName}`);
  const url = new URL(sourceUrl);
  url.pathname = `/${dbName}`;
  process.env.DATABASE_URL = url.toString();
}

const JWT_A = 'jwt-a-'.padEnd(48, 'a');
const JWT_C = 'jwt-c-'.padEnd(48, 'c');
const DEDICATED = 'dedicated-'.padEnd(48, 'd');
setKeys({ JWT_SECRET: JWT_A });

const { encryptSecret, decryptSecret, decryptSecretDetailed } = require('./lib/cryptoSecrets');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}\n        ${err.message}`);
  }
}

const PAY = { purpose: 'payment_credentials', aad: 'store:7:mercy_api_key' };
const AI = { purpose: 'ai_credentials', aad: 'store:7:ai_keys' };
const SECRET = 'mp_live_' + 'x'.repeat(24);

console.log('\n[1] Key ring');

await test('a payment key saved before the fix (JWT_SECRET key) still opens once AI_CREDENTIALS_ENCRYPTION_KEY is set', () => {
  setKeys({ JWT_SECRET: JWT_A });
  const old = encryptSecret(SECRET, PAY);
  setKeys({ JWT_SECRET: JWT_A, AI_CREDENTIALS_ENCRYPTION_KEY: DEDICATED });
  const r = decryptSecretDetailed(old, PAY);
  assert.strictEqual(r.plaintext, SECRET);
  assert.strictEqual(r.current, false, 'it should be flagged for re-encryption');
});

await test('AI_CREDENTIALS_ENCRYPTION_KEY now protects payment keys, as .env.example always said', () => {
  setKeys({ JWT_SECRET: JWT_A, AI_CREDENTIALS_ENCRYPTION_KEY: DEDICATED });
  const fresh = encryptSecret(SECRET, PAY);
  setKeys({ JWT_SECRET: JWT_C, AI_CREDENTIALS_ENCRYPTION_KEY: DEDICATED });
  const r = decryptSecretDetailed(fresh, PAY);
  assert.strictEqual(r.plaintext, SECRET);
  assert.strictEqual(r.current, true);
});

await test('with CREDENTIALS_ENCRYPTION_KEY set, changing JWT_SECRET leaves payment and AI keys readable', () => {
  setKeys({ JWT_SECRET: JWT_A, CREDENTIALS_ENCRYPTION_KEY: DEDICATED });
  const pay = encryptSecret(SECRET, PAY);
  const ai = encryptSecret('AIza' + 'k'.repeat(30), AI);
  setKeys({ JWT_SECRET: JWT_C, CREDENTIALS_ENCRYPTION_KEY: DEDICATED });
  assert.strictEqual(decryptSecret(pay, PAY), SECRET);
  assert.ok(decryptSecret(ai, AI).startsWith('AIza'));
});

await test('changing JWT_SECRET with no dedicated key fails loudly, and CREDENTIALS_ENCRYPTION_KEY_PREVIOUS recovers it', () => {
  setKeys({ JWT_SECRET: JWT_A });
  const old = encryptSecret(SECRET, PAY);
  setKeys({ JWT_SECRET: JWT_C });
  assert.throws(() => decryptSecret(old, PAY), (err) => err.code === 'CREDENTIAL_UNDECRYPTABLE');
  setKeys({ JWT_SECRET: JWT_C, CREDENTIALS_ENCRYPTION_KEY_PREVIOUS: `unrelated, ${JWT_A}` });
  const r = decryptSecretDetailed(old, PAY);
  assert.strictEqual(r.plaintext, SECRET);
  assert.strictEqual(r.current, false);
});

await test('trying several keys does not weaken tenant binding: another store\'s ciphertext is still rejected', () => {
  setKeys({ JWT_SECRET: JWT_A, CREDENTIALS_ENCRYPTION_KEY: DEDICATED, CREDENTIALS_ENCRYPTION_KEY_PREVIOUS: JWT_C });
  const store7 = encryptSecret(SECRET, PAY);
  assert.throws(() => decryptSecret(store7, { ...PAY, aad: 'store:8:mercy_api_key' }));
  assert.throws(() => decryptSecret(store7, { ...PAY, purpose: 'ai_credentials' }));
});

await test('the error names the fix and contains no key material', () => {
  setKeys({ JWT_SECRET: JWT_A });
  const old = encryptSecret(SECRET, PAY);
  setKeys({ JWT_SECRET: JWT_C });
  try {
    decryptSecret(old, PAY);
    assert.fail('expected a throw');
  } catch (err) {
    assert.match(err.message, /CREDENTIALS_ENCRYPTION_KEY_PREVIOUS/);
    for (const s of [SECRET, JWT_A, JWT_C]) assert.ok(!err.message.includes(s));
  }
});

await test('legacy plaintext values are still accepted', () => {
  assert.strictEqual(decryptSecret('AIzaLegacyPlain', AI), 'AIzaLegacyPlain');
});

if (!dbName) {
  console.log('\nSKIP [2]: DATABASE_URL not set; skipping the re-encryption pass.');
} else {
  console.log('\n[2] Startup re-encryption (real PostgreSQL)');
  const pool = require('./db');
  const current = (await pool.query('SELECT current_database() AS d')).rows[0].d;
  assert.strictEqual(current, dbName, 'must run in its own database, never the shared one');
  const { runMigrations } = require('./lib/migrate');
  const { reencryptStoredCredentials } = require('./lib/credentialRotation');
  try {
    setKeys({ JWT_SECRET: JWT_A });
    assert.ok(await runMigrations(1, 50), 'migrations failed');
    const s1 = (await pool.query("INSERT INTO stores (name, setup_completed) VALUES ('Old Key Shop', true) RETURNING id")).rows[0].id;
    const s2 = (await pool.query("INSERT INTO stores (name, setup_completed) VALUES ('Lost Key Shop', true) RETURNING id")).rows[0].id;
    const payAad = (id, what) => ({ purpose: 'payment_credentials', aad: `store:${id}:mercy_${what}` });
    // Store 1: everything on the old JWT-derived key.
    await pool.query('UPDATE stores SET mercy_pay_api_key = $1, mercy_pay_webhook_secret = $2, vision_gemini_key = $3 WHERE id = $4', [
      encryptSecret(SECRET, payAad(s1, 'api_key')),
      encryptSecret('whsec_' + 'w'.repeat(20), payAad(s1, 'webhook_secret')),
      encryptSecret('AIza' + 'g'.repeat(30), { purpose: 'ai_credentials', aad: `store:${s1}:ai_keys` }),
      s1,
    ]);
    // Store 2: encrypted with a key nobody has any more.
    setKeys({ JWT_SECRET: 'gone-'.padEnd(48, 'z') });
    await pool.query('UPDATE stores SET mercy_pay_api_key = $1 WHERE id = $2', [encryptSecret(SECRET, payAad(s2, 'api_key')), s2]);
    const before = (await pool.query('SELECT mercy_pay_api_key FROM stores WHERE id = $1', [s1])).rows[0].mercy_pay_api_key;

    // The shop changes JWT_SECRET, adds a dedicated key, and keeps the old one as PREVIOUS.
    setKeys({ JWT_SECRET: JWT_C, CREDENTIALS_ENCRYPTION_KEY: DEDICATED, CREDENTIALS_ENCRYPTION_KEY_PREVIOUS: JWT_A });

    await test('a dry run counts what would change and changes nothing', async () => {
      const r = await reencryptStoredCredentials({ dryRun: true });
      assert.strictEqual(r.reencrypted, 3);
      const now = (await pool.query('SELECT mercy_pay_api_key FROM stores WHERE id = $1', [s1])).rows[0].mercy_pay_api_key;
      assert.strictEqual(now, before);
    });

    let report;
    await test('the startup pass re-encrypts every secret still on an old key', async () => {
      report = await reencryptStoredCredentials();
      assert.strictEqual(report.reencrypted, 3);
      const row = (await pool.query('SELECT * FROM stores WHERE id = $1', [s1])).rows[0];
      assert.notStrictEqual(row.mercy_pay_api_key, before);
      for (const [col, opts] of [
        ['mercy_pay_api_key', payAad(s1, 'api_key')],
        ['mercy_pay_webhook_secret', payAad(s1, 'webhook_secret')],
        ['vision_gemini_key', { purpose: 'ai_credentials', aad: `store:${s1}:ai_keys` }],
      ]) {
        assert.strictEqual(decryptSecretDetailed(row[col], opts).current, true, `${col} should be on the current key`);
      }
    });

    await test('after that, the old key can be removed and everything still opens', async () => {
      setKeys({ JWT_SECRET: JWT_C, CREDENTIALS_ENCRYPTION_KEY: DEDICATED });
      const row = (await pool.query('SELECT mercy_pay_api_key FROM stores WHERE id = $1', [s1])).rows[0];
      assert.strictEqual(decryptSecret(row.mercy_pay_api_key, payAad(s1, 'api_key')), SECRET);
    });

    await test('a secret no key can open is reported by store, without its value', async () => {
      assert.deepStrictEqual(report.undecryptable, [{ table: 'stores', column: 'mercy_pay_api_key', store_id: s2 }]);
    });

    await test('a second run has nothing left to do', async () => {
      const again = await reencryptStoredCredentials();
      assert.strictEqual(again.reencrypted, 0);
    });
  } finally {
    await pool.end();
    await adminQuery(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch((e) => console.warn('drop failed:', e.message));
  }
}

setKeys(Object.fromEntries(Object.entries(saved).filter(([, v]) => v !== undefined)));
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
