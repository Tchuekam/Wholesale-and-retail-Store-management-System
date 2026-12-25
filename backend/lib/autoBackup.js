/**
 * Automatic daily backups.
 *
 * Once a day the hub writes a full snapshot of every set-up store (the same
 * file the 1-click export downloads, so the Backup & Restore screen can restore
 * it as is) to a folder on disk, gzipped, and keeps the newest few. Set
 * AUTO_BACKUP_MIRROR_DIR to a second disk, a USB stick or a synced cloud folder
 * and every file is copied there too, which is what actually survives the
 * counter machine dying.
 *
 *   AUTO_BACKUP            on (default) | off
 *   AUTO_BACKUP_DIR        default: <repo>/backups
 *   AUTO_BACKUP_MIRROR_DIR optional second copy
 *   AUTO_BACKUP_KEEP       files kept per store, default 14
 *
 * Off by default where the disk does not outlive the process (NODE_ENV=test,
 * and Railway, recognised by its RAILWAY_* variables): there it would only fill an
 * ephemeral disk. Set AUTO_BACKUP=on to force it.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const pool = require('../db');
const { STORE_TZ } = require('./storeTime');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const CHECK_EVERY_MS = 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 60 * 1000;
/** magida-auto-<storeId>-<YYYY-MM-DD>.json.gz */
const FILE_RE = /^magida-auto-(\d+)-(\d{4}-\d{2}-\d{2})\.json\.gz$/;

let timer = null;
let firstTimer = null;
let running = null;
let buildSnapshot = null;
const state = { lastRunAt: null, lastError: null, lastWritten: [], errorsByStore: new Map() };

function isEnabled() {
  const flag = String(process.env.AUTO_BACKUP || '').trim().toLowerCase();
  if (['off', 'false', '0', 'no'].includes(flag)) return false;
  if (['on', 'true', '1', 'yes'].includes(flag)) return true;
  if (process.env.NODE_ENV === 'test') return false;
  if (process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_PROJECT_ID) return false;
  return true;
}

function backupDir() {
  return path.resolve(process.env.AUTO_BACKUP_DIR || path.join(__dirname, '..', '..', 'backups'));
}

function mirrorDir() {
  const dir = String(process.env.AUTO_BACKUP_MIRROR_DIR || '').trim();
  return dir ? path.resolve(dir) : null;
}

function keepCount() {
  const n = parseInt(process.env.AUTO_BACKUP_KEEP || '14', 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 365) : 14;
}

/** Today in the store's timezone, so the file for "today" matches the shop's day. */
function localDate(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: STORE_TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function fileName(storeId, date) {
  return `magida-auto-${Number(storeId)}-${date}.json.gz`;
}

async function listFiles(dir, storeId = null) {
  let names = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const name of names) {
    const m = FILE_RE.exec(name);
    if (!m) continue;
    if (storeId != null && Number(m[1]) !== Number(storeId)) continue;
    try {
      const st = await fs.promises.stat(path.join(dir, name));
      out.push({ name, store_id: Number(m[1]), date: m[2], size: st.size, created_at: st.mtime.toISOString() });
    } catch {}
  }
  // Newest first; the date is in the name, so this needs no clock.
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Write via a temp file and rename, so a crash never leaves a half file that looks complete. */
async function writeAtomic(dir, name, data) {
  await fs.promises.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${name}.${process.pid}.tmp`);
  await fs.promises.writeFile(tmp, data, { mode: 0o600 });
  await fs.promises.rename(tmp, path.join(dir, name));
}

async function prune(dir, storeId) {
  const files = await listFiles(dir, storeId);
  for (const f of files.slice(keepCount())) {
    await fs.promises.unlink(path.join(dir, f.name)).catch(() => {});
  }
}

/**
 * Back up every set-up store that has no file for today yet. `force` writes
 * today's file again (used by the "Back up now" button).
 */
async function runOnce({ force = false, storeIds = null } = {}) {
  if (running) {
    if (!force && !storeIds) return running;
    // Wait for any in-flight backup run to finish, then perform this forced/targeted run
    // instead of silently returning the non-forced result.
    await running.catch(() => {});
  }
  const runPromise = (async () => {
    try {
      if (!buildSnapshot) throw new Error('Automatic backup is not initialised');
      const dir = backupDir();
      const mirror = mirrorDir();
      const today = localDate();
      const written = [];
      const errors = [];

      const stores = storeIds
        ? { rows: storeIds.map((id) => ({ id })) }
        : await pool.query('SELECT id FROM stores WHERE setup_completed = true ORDER BY id ASC');

      for (const { id } of stores.rows) {
        const name = fileName(id, today);
        const storeErrors = [];
        try {
          const exists = await fs.promises
            .access(path.join(dir, name))
            .then(() => true)
            .catch(() => false);
          if (exists && !force) continue;

          const snapshot = await buildSnapshot(id);
          const data = await gzip(Buffer.from(JSON.stringify(snapshot)), { level: 6 });
          await writeAtomic(dir, name, data);
          await prune(dir, id);
          if (mirror) {
            try {
              await writeAtomic(mirror, name, data);
              await prune(mirror, id);
            } catch (err) {
              const msg = `The mirror copy failed (${err.code || err.message})`;
              storeErrors.push(msg);
              errors.push(`Store ${id}: ${msg}`);
            }
          }
          written.push(name);
        } catch (err) {
          const msg = err.code || err.message;
          storeErrors.push(msg);
          errors.push(`Store ${id}: ${msg}`);
        }
        if (storeErrors.length) {
          state.errorsByStore.set(Number(id), storeErrors.join('; '));
        } else {
          state.errorsByStore.delete(Number(id));
        }
      }

      state.lastRunAt = new Date().toISOString();
      state.lastError = errors.length ? errors.join('; ') : null;
      state.lastWritten = written;
      if (written.length) console.info(`[backup] Wrote ${written.join(', ')} to ${dir}`);
      if (errors.length) console.error(`[backup] ${state.lastError}`);
      return { written, errors };
    } finally {
      if (running === runPromise) running = null;
    }
  })();
  running = runPromise;
  return runPromise;
}

/** Status for one store, for the Backup & Restore screen. */
async function getStatus(storeId) {
  const enabled = isEnabled();
  const files = enabled ? await listFiles(backupDir(), storeId).catch(() => []) : [];
  return {
    enabled,
    dir: enabled ? backupDir() : null,
    mirror_dir: enabled ? mirrorDir() : null,
    keep: keepCount(),
    last_run_at: state.lastRunAt,
    last_error: storeId != null ? (state.errorsByStore.get(Number(storeId)) || null) : state.lastError,
    last_backup_at: files[0]?.created_at || null,
    files: files.map(({ name, date, size, created_at }) => ({ name, date, size, created_at })),
  };
}

/** The decompressed snapshot JSON of one of this store's files, or null. */
async function readBackup(storeId, name) {
  const m = FILE_RE.exec(String(name || ''));
  if (!m || Number(m[1]) !== Number(storeId)) return null;
  try {
    const data = await fs.promises.readFile(path.join(backupDir(), m[0]));
    return await gunzip(data);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** routes/backup.js hands over its snapshot builder when it loads. */
function setSnapshotBuilder(fn) {
  buildSnapshot = fn;
}

function startAutoBackup() {
  if (!isEnabled() || timer) return false;
  const tick = () => runOnce().catch((err) => console.error('[backup] Automatic backup failed:', err));
  firstTimer = setTimeout(tick, FIRST_RUN_DELAY_MS);
  timer = setInterval(tick, CHECK_EVERY_MS);
  firstTimer.unref?.();
  timer.unref?.();
  console.info(`[backup] Automatic daily backups to ${backupDir()}${mirrorDir() ? ` and ${mirrorDir()}` : ''}`);
  return true;
}

function stopAutoBackup() {
  if (firstTimer) clearTimeout(firstTimer);
  if (timer) clearInterval(timer);
  firstTimer = timer = null;
}

module.exports = {
  setSnapshotBuilder,
  startAutoBackup,
  stopAutoBackup,
  runOnce,
  getStatus,
  readBackup,
  isEnabled,
  localDate,
  fileName,
  FILE_RE,
};
