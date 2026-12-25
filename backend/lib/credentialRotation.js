/**
 * Re-encrypts stored credentials that are still on an old key.
 *
 * lib/cryptoSecrets.js can read a secret encrypted with any configured key or
 * any key in CREDENTIALS_ENCRYPTION_KEY_PREVIOUS, but new secrets are written
 * with the current key only. This pass, run once at startup, moves every
 * stored secret onto the current key, so after a key change:
 *
 *   1. set the new key and put the old one in CREDENTIALS_ENCRYPTION_KEY_PREVIOUS
 *   2. restart: the log says how many secrets were re-encrypted
 *   3. once it reports none left on an old key, remove the _PREVIOUS value
 *
 * A secret no configured key can open is reported (table, column and store
 * id, never the value) instead of being skipped in silence: it means payments
 * or AI features for that store are not working until someone re-enters it.
 *
 * Legacy plaintext rows (from before encryption existed) are left as they
 * are; the routes that read them still accept them.
 */

'use strict';

const pool = require('../db');
const { decryptSecretDetailed, encryptSecret } = require('./cryptoSecrets');

const STORE_COLUMNS = [
  { column: 'vision_gemini_key', purpose: 'ai_credentials', aad: (row) => `store:${row.id}:ai_keys` },
  { column: 'vision_groq_key', purpose: 'ai_credentials', aad: (row) => `store:${row.id}:ai_keys` },
  { column: 'mercy_pay_api_key', purpose: 'payment_credentials', aad: (row) => `store:${row.id}:mercy_api_key` },
  {
    column: 'mercy_pay_webhook_secret',
    purpose: 'payment_credentials',
    aad: (row) => `store:${row.id}:mercy_webhook_secret`,
  },
];

// Mirrors buildAad in lib/ai/credentialStore.js.
function providerAad(row) {
  const userId = row.scope === 'user' && row.user_id ? Number(row.user_id) : 0;
  return `store:${Number(row.store_id)}:user:${userId}:provider:${row.provider}`;
}

function isMissingSchema(err) {
  return err && (err.code === '42703' || err.code === '42P01');
}

async function rotateRows({ db, rows, table, column, purpose, aad, storeIdOf, dryRun, report }) {
  for (const row of rows) {
    const stored = row[column];
    if (typeof stored !== 'string' || !stored.startsWith('enc:v1:')) continue;
    let result;
    try {
      result = decryptSecretDetailed(stored, { purpose, aad: aad(row), allowLegacyPlaintext: false });
    } catch {
      report.undecryptable.push({ table, column, store_id: storeIdOf(row) });
      continue;
    }
    if (!result || result.current) continue;
    if (dryRun) {
      report.reencrypted += 1;
      continue;
    }
    const fresh = encryptSecret(result.plaintext, { purpose, aad: aad(row) });
    // Only replace the exact value we read, so a concurrent edit always wins.
    const upd = await db.query(`UPDATE ${table} SET ${column} = $1 WHERE id = $2 AND ${column} = $3`, [
      fresh,
      row.id,
      stored,
    ]);
    report.reencrypted += upd.rowCount;
  }
}

async function reencryptStoredCredentials({ db = pool, dryRun = false } = {}) {
  const report = { reencrypted: 0, undecryptable: [] };

  for (const target of STORE_COLUMNS) {
    let rows;
    try {
      ({ rows } = await db.query(
        `SELECT id, ${target.column} FROM stores WHERE ${target.column} LIKE 'enc:v1:%'`
      ));
    } catch (err) {
      if (isMissingSchema(err)) continue;
      throw err;
    }
    await rotateRows({
      db,
      rows,
      table: 'stores',
      column: target.column,
      purpose: target.purpose,
      aad: target.aad,
      storeIdOf: (row) => row.id,
      dryRun,
      report,
    });
  }

  try {
    const { rows } = await db.query(
      `SELECT id, store_id, user_id, scope, provider, encrypted_key
         FROM ai_provider_credentials WHERE encrypted_key LIKE 'enc:v1:%'`
    );
    await rotateRows({
      db,
      rows,
      table: 'ai_provider_credentials',
      column: 'encrypted_key',
      purpose: 'ai_credentials',
      aad: providerAad,
      storeIdOf: (row) => row.store_id,
      dryRun,
      report,
    });
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
  }

  return report;
}

/** Startup wrapper: never throws, logs counts only. */
async function rotateCredentialsOnStartup() {
  try {
    const report = await reencryptStoredCredentials();
    if (report.reencrypted > 0) {
      console.log(`[credentials] Re-encrypted ${report.reencrypted} stored secret(s) with the current key.`);
    }
    if (report.undecryptable.length > 0) {
      const where = report.undecryptable.map((u) => `${u.table}.${u.column} (store ${u.store_id})`).join(', ');
      console.error(
        `[credentials] ${report.undecryptable.length} stored secret(s) cannot be decrypted with any configured key: ${where}. ` +
          'Payments or AI features for those stores will not work. If an encryption key or JWT_SECRET changed, ' +
          'put the old value in CREDENTIALS_ENCRYPTION_KEY_PREVIOUS and restart; otherwise re-enter the keys in Settings.'
      );
    }
    return report;
  } catch (err) {
    console.error('[credentials] Key rotation check failed:', err.message);
    return null;
  }
}

module.exports = { reencryptStoredCredentials, rotateCredentialsOnStartup };
