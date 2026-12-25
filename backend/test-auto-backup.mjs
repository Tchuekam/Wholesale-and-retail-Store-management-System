/**
 * Automatic daily backups (lib/autoBackup.js), against a real database.
 *
 *   DATABASE_URL=postgresql://... node test-auto-backup.mjs
 *
 * Creates and drops its own database (the user in DATABASE_URL must be allowed
 * to CREATE DATABASE, as the CI service user is), and writes to a temporary
 * folder it removes afterwards.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

if (!process.env.DATABASE_URL) {
  console.log('SKIP: DATABASE_URL is not set; this suite needs a PostgreSQL server.');
  process.exit(0);
}

const { Client } = require('pg');
const sourceUrl = process.env.DATABASE_URL;
const dbName = `magida_autobk_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
async function adminQuery(sql) {
  const c = new Client({ connectionString: sourceUrl });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}
await adminQuery(`CREATE DATABASE ${dbName}`);
const isolated = new URL(sourceUrl);
isolated.pathname = `/${dbName}`;
process.env.DATABASE_URL = isolated.toString();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'magida-autobackup-'));
const dir = path.join(tmp, 'main');
const mirror = path.join(tmp, 'mirror');
process.env.AUTO_BACKUP = 'on';
process.env.AUTO_BACKUP_DIR = dir;
process.env.AUTO_BACKUP_MIRROR_DIR = mirror;
process.env.AUTO_BACKUP_KEEP = '3';

// Loading the route hands its snapshot builder to the backup module.
require('./routes/backup');
const autoBackup = require('./lib/autoBackup');
const pool = require('./db');
const { runMigrations } = require('./lib/migrate');

let pass = 0;
let fail = 0;
function check(label, ok, detail = '') {
  if (ok) {
    pass++;
    console.log(`  PASS  ${label}`);
  } else {
    fail++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

try {
  if (!(await runMigrations(1, 50))) throw new Error('Migrations failed');
  await pool.query(
    "INSERT INTO stores (name, setup_completed, vision_gemini_key) VALUES ('Backup Test Shop', true, 'secret-key-must-not-leak')"
  );
  const stores = await pool.query('SELECT id FROM stores WHERE setup_completed = true ORDER BY id ASC');
  const storeId = stores.rows[0].id;
  const today = autoBackup.localDate();
  const name = autoBackup.fileName(storeId, today);

  console.log('\nAutomatic backups\n');

  const first = await autoBackup.runOnce();
  check('a run writes today\'s file for every set-up store', first.written.length === stores.rows.length, JSON.stringify(first));
  check('no errors', first.errors.length === 0, first.errors.join('; '));
  check('the file is in the backup folder', fs.existsSync(path.join(dir, name)));
  check('the file is copied to the mirror folder', fs.existsSync(path.join(mirror, name)));

  const mode = fs.statSync(path.join(dir, name)).mode & 0o777;
  check('the file is readable by its owner only', process.platform === 'win32' || mode === 0o600, mode.toString(8));

  const snapshot = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, name))).toString('utf8'));
  check('it is a restorable snapshot (same format as the 1-click export)', snapshot.magida_backup_version === '2.0' && snapshot.store_id === storeId && snapshot.data && Array.isArray(snapshot.data.sales));
  check('no third-party API keys in the file', snapshot.data.store && !('vision_gemini_key' in snapshot.data.store));

  const second = await autoBackup.runOnce();
  check('a second run the same day writes nothing', second.written.length === 0, JSON.stringify(second));

  const forced = await autoBackup.runOnce({ force: true, storeIds: [storeId] });
  check('"Back up now" rewrites today\'s file', forced.written.length === 1 && forced.written[0] === name);

  // Older days, to exercise rotation (KEEP=3).
  for (const d of ['2020-01-01', '2020-01-02', '2020-01-03', '2020-01-04']) {
    fs.writeFileSync(path.join(dir, autoBackup.fileName(storeId, d)), zlib.gzipSync('{}'));
  }
  await autoBackup.runOnce({ force: true, storeIds: [storeId] });
  const kept = (await autoBackup.getStatus(storeId)).files.map((f) => f.date);
  check('only the newest 3 files are kept', kept.length === 3 && kept[0] === today && !kept.includes('2020-01-01'), kept.join(', '));

  const status = await autoBackup.getStatus(storeId);
  check('status reports it as enabled with both folders', status.enabled && status.dir === dir && status.mirror_dir === mirror);
  check('status reports the last backup time', Boolean(status.last_backup_at));

  const read = await autoBackup.readBackup(storeId, name);
  check('a file can be read back as JSON', read && JSON.parse(read.toString('utf8')).store_id === storeId);
  check('another store\'s file is refused', (await autoBackup.readBackup(storeId + 999, name)) === null);
  check('a path outside the folder is refused', (await autoBackup.readBackup(storeId, `../${name}`)) === null);
  check('a made-up name is refused', (await autoBackup.readBackup(storeId, 'passwd')) === null);

  check('no temp files are left behind', !fs.readdirSync(dir).some((f) => f.endsWith('.tmp')));

  process.env.AUTO_BACKUP = 'off';
  check('AUTO_BACKUP=off turns it off', autoBackup.isEnabled() === false);
  process.env.AUTO_BACKUP = '';
  process.env.RAILWAY_ENVIRONMENT = 'production';
  check('off by default on Railway (its disk does not survive a redeploy)', autoBackup.isEnabled() === false);
  delete process.env.RAILWAY_ENVIRONMENT;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
  await pool.end();
  await adminQuery(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch((e) => console.warn('drop failed:', e.message));
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
