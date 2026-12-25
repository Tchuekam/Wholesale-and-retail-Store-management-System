const path = require('path');
if (process.env.NODE_ENV !== 'test') {
  require('dotenv').config({ path: path.join(__dirname, '.env') });
}
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const compression = require('compression');

const { runMigrations } = require('./lib/migrate');
const { closeInterruptedTurns } = require('./lib/agentConversations');
const { rotateCredentialsOnStartup } = require('./lib/credentialRotation');
const { usesDedicatedEncryptionKey } = require('./lib/cryptoSecrets');
const { startHubDiscovery, stopHubDiscovery, getHubInfo, getLocalIPv4Addresses } = require('./lib/discovery');
const { assertProductionSecrets } = require('./middleware/auth');
const { resolveTrustProxy } = require('./lib/trustProxy');
const { publishWritesMiddleware, openStream, closeAllStreams } = require('./lib/liveEvents');
const { startAutoBackup, stopAutoBackup } = require('./lib/autoBackup');
const { requireAuth } = require('./middleware/auth');

const authRoutes = require('./routes/auth');
const productRoutes = require('./routes/products');
const inventoryRoutes = require('./routes/inventory');
const syncRoutes = require('./routes/sync');
const reportRoutes = require('./routes/reports');
const setupRoutes = require('./routes/setup');
const deviceRoutes = require('./routes/devices');
const backupRoutes = require('./routes/backup');
const copilotRoutes = require('./routes/copilot');
const agentRoutes = require('./routes/agent');
const purchasingRoutes = require('./routes/purchasing');
const customerRoutes = require('./routes/customers');
const expenseRoutes = require('./routes/expenses');
const downloadsRoutes = require('./routes/downloads');
const telemetryRoutes = require('./routes/telemetry');
const visionRoutes = require('./routes/vision');
const duesRoutes = require('./routes/dues');
const proformaRoutes = require('./routes/proformas');
const paymentRoutes = require('./routes/payments');
const commandCenterRoutes = require('./routes/commandCenter');

const pool = require('./db');
const { getCommitSha, getAppVersion, getVersionCode, BUILD_TIME } = require('./lib/version');

const app = express();
app.disable('x-powered-by');
let isShuttingDown = false;

// Which reverse proxy may report the client's address (see lib/trustProxy.js)
app.set('trust proxy', resolveTrustProxy());

// Compress text responses: the app bundle on a phone's first visit, and API
// JSON such as the catalog sync, which grows with the product list. Nothing
// here streams except the live change feed, which must reach the device the
// moment it is written and is skipped; already-compressed downloads (APKs,
// images) are skipped too.
app.use(
  compression({
    filter: (req, res) => {
      if (
        req.path === '/api/live/events' ||
        req.path === '/api/agent/chat/stream' ||
        String(req.headers.accept || '').toLowerCase().includes('text/event-stream')
      ) {
        return false;
      }
      return compression.filter(req, res);
    },
  })
);

// Standard HTTP security headers (compatible with LAN POS, PWA, and Capacitor WebViews)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (isShuttingDown) {
    res.setHeader('Connection', 'close');
  }
  if (req.path.startsWith('/api/') && !req.path.startsWith('/api/downloads/')) {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
  }
  next();
});

// Support Private Network Access (PNA) for Web POS to LAN Hub communication
app.use((req, res, next) => {
  if (req.headers['access-control-request-private-network']) {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  next();
});

const allowedCorsOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',')
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  : null;

app.use(
  cors({
    origin: allowedCorsOrigins
      ? (origin, callback) => {
          // Allow same-origin / non-browser requests (no Origin header) or normalized allowlist matches
          if (!origin) return callback(null, true);
          const normalized = String(origin).trim().replace(/\/+$/, '');
          if (allowedCorsOrigins.includes(normalized)) {
            return callback(null, true);
          }
          return callback(null, false);
        }
      : '*',
    credentials: Boolean(allowedCorsOrigins),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-device-id',
      'x-install-id',
      'x-command-center-key',
      'X-Idempotency-Key',
      'X-Requested-With',
      'Accept',
      'Origin',
      'Access-Control-Request-Private-Network',
    ],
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
// A full backup of a busy store is larger than any ordinary request, and a
// restore that fails with 413 is a backup that cannot be used. Only the
// admin-only restore endpoint gets the larger allowance; this parser runs first
// and the general one below then skips the already-parsed body.
app.use('/api/backup/import', express.json({ limit: process.env.BACKUP_IMPORT_LIMIT || '100mb' }));
app.use(
  express.json({
    limit: '20mb',
    verify: (req, _res, buf) => {
      // Preserve exact raw bytes for cryptographic webhook HMAC verification (e.g., Mercy Pay)
      if (req.originalUrl && req.originalUrl.toLowerCase().startsWith('/api/payments/webhook')) {
        req.rawBody = buf.toString('utf8');
      }
    },
  })
);

app.get('/api/health', async (req, res) => {
  if (isShuttingDown) {
    return res.status(503).json({
      ok: false,
      shutting_down: true,
      time: new Date().toISOString(),
      version: getAppVersion(),
      commit: getCommitSha(),
    });
  }
  let dbStatus = 'disconnected';
  let latencyMs = 0;
  try {
    const start = Date.now();
    await pool.query('SELECT 1');
    latencyMs = Date.now() - start;
    dbStatus = 'connected';
  } catch (err) {
    console.error('[health] DB connectivity error:', err.message);
    dbStatus = 'error';
  }
  res.status(dbStatus === 'connected' ? 200 : 503).json({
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
    console.error('[health] DB connectivity error:', err.message);
    dbStatus = 'error';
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
  const origin = `${req.protocol}://${req.get('host')}`;
  res.json({
    latestVersion: version,
    latestVersionCode: versionCode,
    minimumSupportedVersionCode: 10000,
    updateRequired: false,
    downloadUrl: `${origin}/downloads/MAGIDA-latest.apk`,
    latestApkUrl: `${origin}/downloads/MAGIDA-latest.apk`,
    manifestUrl: `${origin}/downloads/latest.json`,
    releasedAt: BUILD_TIME,
    releaseNotes: `MAGIDA v${version} release — Business Predictions, Visual Counter camera recognition, Daily Z-Report, Bulk CSV import, and offline-first sync.`,
  });
});

// Local discovery info endpoint for LAN subnet scanner
app.get('/api/discovery/info', async (req, res, next) => {
  try {
    const port = process.env.PORT || 4000;
    const info = await getHubInfo(port);
    res.json(info);
  } catch (err) {
    next(err);
  }
});

// Live change feed. Every successful write publishes the topics it touched to
// the store's open devices, which then refresh at once (see lib/liveEvents.js).
app.use(publishWritesMiddleware);
app.get(
  '/api/live/events',
  (req, res, next) => Promise.resolve(requireAuth(req, res, next)).catch(next),
  openStream
);

app.use('/api/setup', setupRoutes);
app.use('/api/devices', deviceRoutes);
app.use('/api/backup', backupRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/sync', syncRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/copilot', copilotRoutes);
app.use('/api/agent', agentRoutes);
app.use('/api/purchasing', purchasingRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/downloads', downloadsRoutes);
app.use('/api/telemetry', telemetryRoutes);
app.use('/api/vision', visionRoutes);
app.use('/api/dues', duesRoutes);
app.use('/api/proformas', proformaRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/command-center', commandCenterRoutes);

// Serve the built Super-Admin Private Command Center at /command-center when present
const commandCenterDir = process.env.COMMAND_CENTER_DIR
  ? path.resolve(process.env.COMMAND_CENTER_DIR)
  : path.resolve(__dirname, '../private-command-center/dist');

if (process.env.SERVE_COMMAND_CENTER !== 'false' && fs.existsSync(path.join(commandCenterDir, 'index.html'))) {
  const NO_CACHE_CC = new Set(['index.html']);
  app.use(
    '/command-center',
    express.static(commandCenterDir, {
      index: 'index.html',
      setHeaders: (res, filePath) => {
        const base = path.basename(filePath);
        if (NO_CACHE_CC.has(base)) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    })
  );
  app.get('/command-center/*', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(commandCenterDir, 'index.html'));
  });
  console.log(`Serving Command Center from ${commandCenterDir} at /command-center`);
}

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
  const NO_CACHE_FILES = new Set(['index.html', 'sw.js', 'registerSW.js', 'manifest.webmanifest']);
  app.use(
    express.static(staticDir, {
      index: false,
      setHeaders: (res, filePath) => {
        const base = path.basename(filePath);
        if (NO_CACHE_FILES.has(base)) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    })
  );

  // On local Store Hubs without locally staged APK files in frontend/dist/downloads,
  // route /downloads/* cleanly through the backend downloads controller instead of
  // falling through to SPA index.html.
  app.get('/downloads/MAGIDA-latest.apk', (req, res) => {
    res.redirect(302, '/api/downloads/magida.apk?source=hub_download');
  });
  app.get('/downloads/latest.json', (req, res) => {
    res.redirect(302, '/api/downloads/manifest');
  });

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(staticDir, 'index.html'));
  });

  console.log(`Serving frontend from ${staticDir}`);
}

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON request body' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request payload too large' });
  }
  if (err && (err.code === '22P02' || err.code === '22007' || err.code === '22008')) {
    return res.status(400).json({ error: 'Invalid identifier or date parameter format' });
  }
  if (err && err.code === '23505') {
    return res.status(409).json({ error: 'Duplicate record conflict' });
  }
  console.error('[server] Unhandled request error:', err);
  res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 500).json({
    error: err?.status && err.status >= 400 && err.status < 500 ? err.message : 'Internal server error',
  });
});

const PORT = process.env.PORT || 4000;

async function startServer() {
  // 0. Fail closed in production if JWT_SECRET is missing/default
  assertProductionSecrets();

  // 1. Auto-run database schema migrations idempotently
  await runMigrations();

  // 1a. Agent answers that were still being written when the server last
  //     stopped can never finish; close them so the app stops waiting on them.
  const interrupted = await closeInterruptedTurns();
  if (interrupted > 0) console.log(`[agent] Closed ${interrupted} answer(s) interrupted by the last shutdown.`);

  // 1b. Move stored payment/AI keys onto the current encryption key, and say
  //     loudly if any can no longer be decrypted (see lib/credentialRotation.js).
  if (process.env.NODE_ENV === 'production' && !usesDedicatedEncryptionKey()) {
    console.warn(
      '[credentials] CREDENTIALS_ENCRYPTION_KEY is not set, so stored payment and AI keys are encrypted with a key ' +
        'derived from JWT_SECRET. If you ever change JWT_SECRET, put the old value in CREDENTIALS_ENCRYPTION_KEY_PREVIOUS ' +
        'or those keys stop working.'
    );
  }
  await rotateCredentialsOnStartup();

  // 2. Start Express HTTP server
  const httpServer = app.listen(PORT, () => {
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

    // 4. Periodically prune expired revoked_tokens, stale pairing sessions, and expired confirmations
    const pruneExpiredSecurityRows = () => {
      pool.query('DELETE FROM revoked_tokens WHERE expires_at < now()').catch(() => {});
      pool
        .query("DELETE FROM pairing_sessions WHERE expires_at < now() - interval '24 hours' AND claimed_at IS NULL")
        .catch(() => {});
      pool
        .query("DELETE FROM agent_pending_confirmations WHERE expires_at < now() - interval '24 hours'")
        .catch(() => {});
    };
    pruneExpiredSecurityRows();
    const pruneInterval = setInterval(pruneExpiredSecurityRows, 6 * 60 * 60 * 1000);
    if (typeof pruneInterval.unref === 'function') pruneInterval.unref();

    // 5. Daily automatic backup of every store (see lib/autoBackup.js)
    startAutoBackup();
  });

  const shutdown = (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[server] Received ${signal}, shutting down gracefully...`);
    stopHubDiscovery();
    closeAllStreams();
    stopAutoBackup();
    httpServer.close(() => {
      pool.end().catch(() => {}).finally(() => process.exit(0));
    });
    if (typeof httpServer.closeIdleConnections === 'function') {
      httpServer.closeIdleConnections();
    }
    setTimeout(() => {
      if (typeof httpServer.closeAllConnections === 'function') {
        httpServer.closeAllConnections();
      }
      pool.end().catch(() => {}).finally(() => process.exit(1));
    }, 10_000).unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  return httpServer;
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start Magida Hub:', err);
    process.exit(1);
  });
}

module.exports = { app, startServer };
