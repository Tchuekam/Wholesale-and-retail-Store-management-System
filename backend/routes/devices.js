const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const { JWT_SECRET, requireAuth, requireAdmin } = require('../middleware/auth');
const { pairingRateLimiter } = require('../middleware/rateLimit');
const { getLocalIPv4Addresses } = require('../lib/discovery');

const router = express.Router();

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// POST /api/devices/pairing/start — Hub admin initiates a pairing session
router.post('/pairing/start', requireAuth, requireAdmin, async (req, res) => {
  try {
    const sessionId = crypto.randomUUID();
    const pairingCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    const payload = {
      type: 'magida_pairing',
      session_id: sessionId,
      store_id: req.user.store_id,
      pairing_code: pairingCode,
    };
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '10m' });

    await pool.query(
      `INSERT INTO pairing_sessions (session_id, store_id, pairing_code, token, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [sessionId, req.user.store_id, pairingCode, token, expiresAt]
    );

    const port = process.env.PORT || 4000;
    const ips = getLocalIPv4Addresses();
    const hostHeader = req.headers.host ? req.headers.host.split(':')[0] : null;
    if (
      hostHeader &&
      hostHeader !== 'localhost' &&
      hostHeader !== '127.0.0.1' &&
      !ips.includes(hostHeader) &&
      !hostHeader.startsWith('169.254.')
    ) {
      ips.unshift(hostHeader);
    }
    const hubUrls = ips.map((ip) => `http://${ip}:${port}`);

    res.json({
      session_id: sessionId,
      pairing_code: pairingCode,
      token,
      expires_at: expiresAt.toISOString(),
      store_id: req.user.store_id,
      hub_urls: hubUrls,
    });
  } catch (err) {
    console.error('Pairing start error:', err);
    res.status(500).json({ error: 'Could not generate pairing session' });
  }
});

// GET /api/devices/pairing/status/:session_id — Check if device connected
router.get('/pairing/status/:session_id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT claimed_at, claimed_by_device_id, expires_at FROM pairing_sessions WHERE session_id = $1 AND store_id = $2',
      [req.params.session_id, req.user.store_id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Pairing session not found' });

    const session = rows[0];
    const isExpired = new Date(session.expires_at).getTime() < Date.now();

    res.json({
      claimed: Boolean(session.claimed_at),
      claimed_by: session.claimed_by_device_id,
      expired: isExpired,
    });
  } catch (err) {
    console.error('Pairing status check error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/devices/pairing/complete — Satellite device completes handshake
router.post('/pairing/complete', pairingRateLimiter, async (req, res) => {
  try {
    const { pairing_code, token, device_id, device_name, device_type } = req.body;
    if (!device_id) {
      return res.status(400).json({ error: 'device_id is required' });
    }

    let session = null;

    if (token) {
      try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.type !== 'magida_pairing') throw new Error('Invalid token type');

        const { rows } = await pool.query(
          'SELECT * FROM pairing_sessions WHERE session_id = $1 AND claimed_at IS NULL',
          [decoded.session_id]
        );
        session = rows[0];
      } catch {
        // Fallback to checking code below if token failed
      }
    }

    if (!session && pairing_code) {
      const { rows } = await pool.query(
        'SELECT * FROM pairing_sessions WHERE pairing_code = $1 AND claimed_at IS NULL AND expires_at > now()',
        [String(pairing_code).trim()]
      );
      session = rows[0];
    }

    if (!session) {
      return res.status(401).json({ error: 'Invalid, expired, or already used pairing code/token' });
    }

    if (new Date(session.expires_at).getTime() < Date.now()) {
      return res.status(401).json({ error: 'Pairing session has expired. Please generate a new code.' });
    }

    // Generate secure device token
    const deviceTokenPayload = {
      type: 'magida_device',
      device_id: String(device_id).trim(),
      store_id: session.store_id,
      created_at: Date.now(),
    };
    const deviceToken = jwt.sign(deviceTokenPayload, JWT_SECRET, { expiresIn: '365d' });
    const tokenHash = hashToken(deviceToken);

    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;
    const finalDeviceName = device_name ? String(device_name).trim() : `Till ${String(device_id).slice(-4)}`;
    const finalDeviceType = ['pos', 'tablet', 'phone', 'desktop'].includes(device_type) ? device_type : 'phone';

    // Register or update device in database
    await pool.query(
      `INSERT INTO devices (device_id, store_id, device_name, device_type, device_token_hash, status, ip_address, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, now())
       ON CONFLICT (device_id) DO UPDATE SET
         store_id = EXCLUDED.store_id,
         device_name = EXCLUDED.device_name,
         device_type = EXCLUDED.device_type,
         device_token_hash = EXCLUDED.device_token_hash,
         status = 'active',
         ip_address = EXCLUDED.ip_address,
         last_seen_at = now()`,
      [String(device_id).trim(), session.store_id, finalDeviceName, finalDeviceType, tokenHash, clientIp]
    );

    // Mark pairing session claimed
    await pool.query(
      'UPDATE pairing_sessions SET claimed_at = now(), claimed_by_device_id = $1 WHERE id = $2',
      [device_id, session.id]
    );

    const storeRes = await pool.query(
      'SELECT id, name, currency, address, phone, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
      [session.store_id]
    );

    res.json({
      ok: true,
      device_token: deviceToken,
      device_id: device_id,
      store: storeRes.rows[0],
    });
  } catch (err) {
    console.error('Pairing complete error:', err);
    res.status(500).json({ error: 'Pairing failed' });
  }
});

// GET /api/devices/staff-list — Retrieve active store staff for lock screen
router.get('/staff-list', async (req, res) => {
  try {
    // Check Authorization header for user or device token
    const authHeader = req.headers.authorization;
    let storeId = null;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7);
      try {
        const decoded = jwt.verify(token, JWT_SECRET);
        storeId = decoded.store_id;

        // If it's a device token, verify it is not revoked
        if (decoded.type === 'magida_device') {
          const dev = await pool.query('SELECT status FROM devices WHERE device_id = $1 AND store_id = $2', [
            decoded.device_id,
            storeId,
          ]);
          if (!dev.rows[0] || dev.rows[0].status !== 'active') {
            return res.status(403).json({ error: 'Device access revoked' });
          }
        }
      } catch {
        // Token invalid
      }
    }

    // If no storeId yet, default to store 1 on local hub
    if (!storeId) {
      const storeRes = await pool.query('SELECT id FROM stores ORDER BY id ASC LIMIT 1');
      if (storeRes.rows[0]) storeId = storeRes.rows[0].id;
    }

    if (!storeId) return res.json({ staff: [] });

    // The eight preset emergency accounts are deliberately not staff. Listing
    // them here would put eight people who do not work at this shop on the lock
    // screen, in front of the real cashiers, forever. They are reachable from
    // the Emergency Login Credentials screen, which is where a shop looks when
    // it actually needs them.
    const { rows } = await pool.query(
      `SELECT id, name, email, role, avatar_url, max_discount_percent,
              (pin_hash IS NOT NULL) AS has_pin,
              (password_hash IS NOT NULL AND NOT is_passwordless) AS has_password
       FROM users
       WHERE store_id = $1 AND active = true AND NOT is_preset
       ORDER BY role = 'admin' DESC, role = 'manager' DESC, name ASC`,
      [storeId]
    );

    res.json({ staff: rows });
  } catch (err) {
    console.error('Staff list error:', err);
    res.status(500).json({ error: 'Could not load staff list' });
  }
});

// GET /api/devices — List all devices (Admin only)
router.get('/', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, device_id, device_name, device_type, status, ip_address, paired_at, last_seen_at
       FROM devices
       WHERE store_id = $1
       ORDER BY last_seen_at DESC`,
      [req.user.store_id]
    );
    res.json(rows);
  } catch (err) {
    console.error('List devices error:', err);
    res.status(500).json({ error: 'Could not retrieve devices' });
  }
});

// PATCH /api/devices/:id — Update device name or status
router.patch('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { device_name, status } = req.body;
    if (status && !['active', 'revoked'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const { rows } = await pool.query(
      `UPDATE devices SET
         device_name = COALESCE($1, device_name),
         status = COALESCE($2, status)
       WHERE id = $3 AND store_id = $4
       RETURNING id, device_id, device_name, device_type, status, last_seen_at`,
      [device_name ? String(device_name).trim() : null, status || null, req.params.id, req.user.store_id]
    );

    if (!rows[0]) return res.status(404).json({ error: 'Device not found' });
    res.json(rows[0]);
  } catch (err) {
    console.error('Update device error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// DELETE /api/devices/:id or POST /api/devices/:id/revoke — Revoke device access
router.delete('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE devices SET status = 'revoked'
       WHERE id = $1 AND store_id = $2
       RETURNING id, device_id, device_name, status`,
      [req.params.id, req.user.store_id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Device not found' });
    res.json({ ok: true, device: rows[0] });
  } catch (err) {
    console.error('Revoke device error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
