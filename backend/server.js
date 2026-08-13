require('dotenv').config();
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');

const authRoutes = require('./routes/auth');
const productRoutes = require('./routes/products');
const inventoryRoutes = require('./routes/inventory');
const syncRoutes = require('./routes/sync');
const reportRoutes = require('./routes/reports');

const app = express();

const corsOrigin = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim())
  : '*';

app.use(
  cors({
    origin: corsOrigin,
    credentials: true,
  })
);
// A till that has been offline all day can push a large backlog in one go.
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/sync', syncRoutes);
app.use('/api/reports', reportRoutes);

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
  // Filenames under assets/ carry a content hash, so a stale one is a file that
  // no longer exists rather than a wrong file. index.html has no hash and is the
  // thing that names the current build, so it must never be served from cache —
  // otherwise a till keeps loading yesterday's app after an update.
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
    // An unknown /api path is a client bug and must stay a JSON 404. Handing it
    // index.html would turn it into a parse error somewhere far from the cause.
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
app.listen(PORT, () => {
  console.log(`Supermarket API running on port ${PORT}`);
  // The address staff type into the phone app. It is a DHCP address that can
  // change when the router restarts, so print it on every boot rather than
  // making someone go hunting through network settings for it.
  for (const [, addrs] of Object.entries(require('os').networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) {
        console.log(`  On this network:  http://${a.address}:${PORT}`);
      }
    }
  }
});
