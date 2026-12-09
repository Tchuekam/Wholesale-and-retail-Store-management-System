const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { Pool } = require('pg');

const poolMax = Number(process.env.DB_POOL_MAX);
const idleTimeout = Number(process.env.DB_IDLE_TIMEOUT_MS);
const connectTimeout = Number(process.env.DB_CONNECT_TIMEOUT_MS);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number.isFinite(poolMax) && poolMax >= 2 ? Math.min(poolMax, 100) : 20,
  idleTimeoutMillis: Number.isFinite(idleTimeout) && idleTimeout >= 1000 ? idleTimeout : 30_000,
  connectionTimeoutMillis: Number.isFinite(connectTimeout) && connectTimeout >= 1000 ? connectTimeout : 10_000,
  // If your Postgres requires SSL (e.g. managed cloud DB), set PGSSL=true in .env
  // Defaults to strict certificate validation (rejectUnauthorized: true) unless PGSSL_REJECT_UNAUTHORIZED=false is explicitly set.
  ssl:
    process.env.PGSSL === 'true'
      ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED === 'false' ? false : true }
      : false,
});

pool.on('error', (err) => {
  console.error('Unexpected error on idle Postgres client', err);
});

module.exports = pool;
