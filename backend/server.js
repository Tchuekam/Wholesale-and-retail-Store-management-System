const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const fs = require('fs');
const express = require('express');
const cors = require('cors');

const { runMigrations } = require('./lib/migrate');
const { startHubDiscovery, getHubInfo, getLocalIPv4Addresses } = require('./lib/discovery');

const authRoutes = require('./routes/auth');
const productRoutes = require('./routes/products');
const inventoryRoutes = require('./routes/inventory');
const syncRoutes = require('./routes/sync');
const reportRoutes = require('./routes/reports');
const setupRoutes = require('./routes/setup');
const deviceRoutes = require('./routes/devices');
const backupRoutes = require('./routes/backup');
const copilotRoutes = require('./routes/copilot');
const purchasingRoutes = require('./routes/purchasing');
const customerRoutes = require('./routes/customers');
const expenseRoutes = require('./routes/expenses');
const downloadsRoutes = require('./routes/downloads');
const telemetryRoutes = require('./routes/telemetry');

const pool = require('./db');
const { getCommitSha, getAppVersion, getVersionCode, BUILD_TIME } = require('./lib/version');

const app = express();

// Support Private Network Access (PNA) for Web POS to LAN Hub communication
app.use((req, res, next) => {
  if (req.headers['access-control-request-private-network']) {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  next();
});

const corsOrigin = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim())
  : '*';

app.use(
  cors({
    origin: corsOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-device-id', 'X-Requested-With', 'Accept', 'Origin', 'Access-Control-Request-Private-Network'],
    exposedHeaders: ['X-App-Version', 'X-Commit-Sha'],
  })
);

// Response version headers
app.use((req, res, next) => {
  res.setHeader('X-App-Version', getAppVersion());
  res.setHeader('X-Commit-Sha', getCommitSha());
  next();
});

// A till that has been offline all day can push a large backlog in one go.
app.use(express.json({ limit: '20mb' }));

app.get('/api/health', async (req, res) => {
  let dbStatus = 'disconnected';
  let latencyMs = 0;
  try {
    const start = Date.now();
    await pool.query('SELECT 1');
    latencyMs = Date.now() - start;
    dbStatus = 'connected';
  } catch (err) {
    dbStatus = `error: ${err.message}`;
  }
  res.json({
    ok: dbStatus === 'connected',
    time: new Date().toISOString(),
    version: getAppVersion(),
    commit: getCommitSha(),
    database: { status: dbStatus, latencyMs },
  });
});

app.get('/api/version', async (req, res) => {
  const version = getAppVersion();
  const commit = getCommitSha();
  const versionCode = getVersionCode(version);
  let dbStatus = 'disconnected';
  let latencyMs = 0;
  try {
    const start = Date.now();
    await pool.query('SELECT 1');
    latencyMs = Date.now() - start;
    dbStatus = 'connected';
  } catch (err) {
    dbStatus = `error: ${err.message}`;
  }
  res.json({
    app: 'magida',
    environment: process.env.NODE_ENV || 'production',
    version,
    versionCode,
    commit,
    buildTime: BUILD_TIME,
    serverTime: new Date().toISOString(),
    database: { status: dbStatus, latencyMs },
  });
});

app.get('/api/mobile/version', (req, res) => {
  const version = getAppVersion();
  const versionCode = getVersionCode(version);
  res.json({
    latestVersion: version,
    latestVersionCode: versionCode,
    minimumSupportedVersionCode: 10000,
    updateRequired: false,
    downloadUrl: `https://tchuekam.com/downloads/magida/MAGIDA-${version}.apk`,
    latestApkUrl: 'https://tchuekam.com/downloads/magida/MAGIDA-latest.apk',
    manifestUrl: 'https://tchuekam.com/downloads/magida/latest.json',
    releasedAt: BUILD_TIME,
    releaseNotes: `MAGIDA v${version} release — modern tactile UI, full intelligence copilot, offline-first sync, and forensic hardening.`,
  });
});

// Local discovery info endpoint for LAN subnet scanner
app.get('/api/discovery/info', async (req, res) => {
  const port = process.env.PORT || 4000;
  const info = await getHubInfo(port);
  res.json(info);
});

app.use('/api/setup', setupRoutes);
app.use('/api/devices', deviceRoutes);
app.use('/api/backup', backupRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/sync', syncRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/copilot', copilotRoutes);
app.use('/api/purchasing', purchasingRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/downloads', downloadsRoutes);
app.use('/api/telemetry', telemetryRoutes);

// Serve the built frontend ourselves when it is sitting next to us.
//
// A shop running the server on its own counter machine has no nginx and no
// reason to install one: this makes `node server.js` the whole system, app and
// API on one port. On a deployment where nginx does serve dist, it reaches
// these routes only for /api, so this costs nothing there.
// Set SERVE_STATIC=false to turn it off, STATIC_DIR to point somewhere else.
const staticDir = process.env.STATIC_DIR
  ? path.resolve(process.env.STATIC_DIR)
  : path.resolve(__dirname, '../frontend/dist');

if (process.env.SERVE_STATIC !== 'false' && fs.existsSync(path.join(staticDir, 'index.html'))) {
  app.use(
    express.static(staticDir, {
      index: false,
      setHeaders: (res, filePath) => {
        if (path.basename(filePath) === 'index.html') {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(staticDir, 'index.html'));
  });

  console.log(`Serving frontend from ${staticDir}`);
}

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

const PORT = process.env.PORT || 4000;

async function startServer() {
  // 1. Auto-run database schema migrations idempotently
  await runMigrations();

  // 2. Start Express HTTP server
  app.listen(PORT, () => {
    console.log(`=========================================`);
    console.log(` MAGIDA STORE HUB RUNNING ON PORT ${PORT} `);
    console.log(`=========================================`);

    const ips = getLocalIPv4Addresses();
    if (ips.length === 0) {
      console.log(`  Local only: http://localhost:${PORT}`);
    } else {
      for (const ip of ips) {
        console.log(`  Store Hub URL: http://${ip}:${PORT}`);
      }
    }

    // 3. Start local network discovery beacon
    startHubDiscovery(PORT);
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start Magida Hub:', err);
  });
}

module.exports = { app, startServer };
