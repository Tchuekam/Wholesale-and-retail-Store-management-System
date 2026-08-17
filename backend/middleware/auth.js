const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'change-this-secret-in-production';

if (!process.env.JWT_SECRET) {
  console.warn(
    '[auth] JWT_SECRET is not set — falling back to a well-known default. ' +
      'Set JWT_SECRET in .env before running in production.'
  );
}

const pool = require('../db');

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'No token provided' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);

    // If it's a device token rather than user token, handle appropriately
    if (payload.type === 'magida_device') {
      req.device = payload;
    }

    req.user = payload; // { id, store_id, role, name, email, max_discount_percent }

    // Check device header if supplied
    const deviceId = req.headers['x-device-id'] || payload.device_id;
    if (deviceId) {
      pool
        .query('SELECT status FROM devices WHERE device_id = $1', [deviceId])
        .then((r) => {
          if (r.rows[0] && r.rows[0].status === 'revoked') {
            return res.status(403).json({ error: 'Device has been revoked by store administrator' });
          }
          next();
        })
        .catch(() => next());
      return;
    }

    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

/** Admin only — user accounts, destructive catalog changes. */
function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

/** Admin or manager — day-to-day operational management (stock, reports, catalog). */
function requireManager(req, res, next) {
  if (req.user?.role !== 'admin' && req.user?.role !== 'manager') {
    return res.status(403).json({ error: 'Manager access required' });
  }
  next();
}

module.exports = { requireAuth, requireAdmin, requireManager, JWT_SECRET };
