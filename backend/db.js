const path = require('path');
if (process.env.NODE_ENV !== 'test') {
  require('dotenv').config({ path: path.join(__dirname, '.env') });
}
const { Pool, types } = require('pg');

// A DATE column (a due date, a receipt date) is a calendar day with no time
// zone. Left to the driver it becomes midnight in the server's zone, which
// reaches the browser as the day before on a hub running on Cameroon time and
// lands a day early when a backup is restored. Keep it as the YYYY-MM-DD the
// database holds.
const PG_DATE_OID = 1082;
types.setTypeParser(PG_DATE_OID, (value) => value);

const poolMax = Number(process.env.DB_POOL_MAX);
const idleTimeout = Number(process.env.DB_IDLE_TIMEOUT_MS);
const connectTimeout = Number(process.env.DB_CONNECT_TIMEOUT_MS);

const connectionString = process.env.DATABASE_URL || '';
const needsAutoSsl =
  process.env.PGSSL !== 'false' &&
  (/proxy\.rlwy\.net/i.test(connectionString) || /[?&]sslmode=require\b/i.test(connectionString));

const sslConfig =
  process.env.PGSSL === 'true'
    ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED === 'false' ? false : true }
    : needsAutoSsl
      ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED === 'true' }
      : false;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number.isFinite(poolMax) && poolMax >= 2 ? Math.min(poolMax, 100) : 20,
  idleTimeoutMillis: Number.isFinite(idleTimeout) && idleTimeout >= 1000 ? idleTimeout : 30_000,
  connectionTimeoutMillis: Number.isFinite(connectTimeout) && connectTimeout >= 1000 ? connectTimeout : 10_000,
  // Managed cloud DBs (Railway external proxy / sslmode=require) auto-enable SSL;
  // private internal Railway Postgres (postgres.railway.internal) and local Postgres use plain TCP unless PGSSL=true.
  ssl: sslConfig,
});

pool.on('error', (err) => {
  console.error('Unexpected error on idle Postgres client', err);
});

module.exports = pool;
