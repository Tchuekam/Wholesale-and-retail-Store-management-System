const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const {
  JWT_SECRET,
  requireAuth,
  requireAdmin,
  verifyAccessToken,
  hashToken,
  timingSafeHexEquals,
} = require('../middleware/auth');
const { pairingRateLimiter, pairingStartRateLimiter, clientIp } = require('../middleware/rateLimit');
const { getLocalIPv4Addresses } = require('../lib/discovery');
const { wrapRouter, parsePositiveInt } = require('../middleware/asyncHandler');

const router = express.Router();

const PAIRING_TTL_MS = 10 * 60 * 1000; // 10 minutes
const PAIRING_REUSE_MIN_REMAINING_MS = 90 * 1000; // Reuse active session if >= 90s remain
const PAIRING_CODE_REGEX = /^\d{6}$/;

// Derive a 256-bit key for encrypting ephemeral pairing tokens at rest so an
// admin can safely recover an active QR code across browser refreshes without
// storing raw bearer/pairing secrets in plaintext in PostgreSQL.
function getPairingEncryptionKey() {
  return crypto.createHash('sha256').update(`${JWT_SECRET}:magida-pairing-v1`).digest();
}

function encryptPairingToken(plaintext) {
  const key = getPairingEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptPairingToken(encoded) {
  if (!encoded || typeof encoded !== 'string') return null;
  const parts = encoded.split('.');
  if (parts.length !== 3) return null;
  try {
    const key = getPairingEncryptionKey();
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Build prioritized, reachable hub URLs for QR pairing.
 * Respects reverse-proxy headers (`x-forwarded-proto` / `x-forwarded-host`) so
 * HTTPS deployments never emit broken `http://domain:4000` URLs, and caps the
 * list to 3 entries so the resulting QR code stays low-density and fast to scan.
 */
function buildHubUrls(req) {
  const port = process.env.PORT || 4000;
  const urls = [];

  // Only honor x-forwarded-* headers when Express's configured trust proxy
  // trusts the peer socket (e.g. Railway / local nginx); otherwise ignore
  // untrusted forwarded headers so LAN clients cannot spoof pairing URLs.
  const trustProxyFn = typeof req.app?.get === 'function' ? req.app.get('trust proxy fn') : null;
  const trustsForwarded =
    typeof trustProxyFn === 'function' && trustProxyFn(req.socket?.remoteAddress || '', 0);

  const protoHeader = trustsForwarded ? req.headers['x-forwarded-proto'] : null;
  const proto =
    typeof protoHeader === 'string' && protoHeader.trim()
      ? protoHeader.split(',')[0].trim().toLowerCase()
      : req.protocol || 'http';

  const rawHost = ((trustsForwarded ? req.headers['x-forwarded-host'] : null) || req.headers.host || '')
    .split(',')[0]
    .trim();
  if (rawHost) {
    const hostName = rawHost.split(':')[0].toLowerCase();
    const isLoopback = hostName === 'localhost' || hostName === '127.0.0.1' || hostName === '[::1]';
    const isApipa = hostName.startsWith('169.254.');
    if (!isLoopback && !isApipa && (proto === 'http' || proto === 'https')) {
      urls.push(`${proto}://${rawHost}`);
    }
  }

  const ips = getLocalIPv4Addresses();
  for (const ip of ips) {
    const url = `http://${ip}:${port}`;
    if (!urls.includes(url)) {
      urls.push(url);
    }
  }

  return urls.slice(0, 3);
}

/** Generate a cryptographically random 6-digit pairing code that does not collide with active sessions. */
async function generateUniquePairingCode(client) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = String(crypto.randomInt(100000, 1000000));
    const clash = await client.query(
      `SELECT 1 FROM pairing_sessions
       WHERE pairing_code = $1 AND claimed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       LIMIT 1`,
      [code]
    );
    if (!clash.rows[0]) return code;
  }
  return String(crypto.randomInt(100000, 1000000));
}

function buildPairingResponse(row, rawToken, hubUrls) {
  const primaryHubUrl = hubUrls[0] || '';
  const qrObject = {
    v: 2,
    hub_urls: hubUrls,
    hub_url: primaryHubUrl,
    token: rawToken,
    pairing_code: row.pairing_code,
    store_id: row.store_id,
  };
  return {
    session_id: row.session_id,
    pairing_code: row.pairing_code,
    token: rawToken,
    expires_at: new Date(row.expires_at).toISOString(),
    remaining_seconds: Math.max(0, Math.floor((new Date(row.expires_at).getTime() - Date.now()) / 1000)),
    store_id: row.store_id,
    hub_urls: hubUrls,
    qr_payload: JSON.stringify(qrObject),
  };
}

// GET /api/devices/pairing/active — Retrieve the currently active unclaimed QR session (survives page refreshes)
router.get('/pairing/active', requireAuth, requireAdmin, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT * FROM pairing_sessions
     WHERE store_id = $1 AND claimed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
     ORDER BY created_at DESC
     LIMIT 1`,
    [req.user.store_id]
  );

  const active = rows[0];
  if (!active) {
    return res.json({ active: false, session: null });
  }

  const rawToken = decryptPairingToken(active.token_encrypted);
  if (!rawToken) {
    return res.json({ active: false, session: null });
  }

  const hubUrls = buildHubUrls(req);
  res.json({ active: true, session: buildPairingResponse(active, rawToken, hubUrls) });
});

// POST /api/devices/pairing/start — Hub admin initiates (or regenerates) a pairing QR session
router.post('/pairing/start', requireAuth, requireAdmin, pairingStartRateLimiter, async (req, res) => {
  const forceNew = Boolean(req.body?.force_new || req.query?.regenerate === 'true');
  const hubUrls = buildHubUrls(req);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Serialize pairing creation per store to prevent duplicate records from
    // rapid clicks, React StrictMode double-effects, or concurrent admin tabs.
    await client.query('SELECT id FROM stores WHERE id = $1 FOR UPDATE', [req.user.store_id]);

    if (!forceNew) {
      const existing = await client.query(
        `SELECT * FROM pairing_sessions
         WHERE store_id = $1 AND claimed_at IS NULL AND revoked_at IS NULL
           AND expires_at > now() + ($2 * interval '1 millisecond')
         ORDER BY created_at DESC
         LIMIT 1`,
        [req.user.store_id, PAIRING_REUSE_MIN_REMAINING_MS]
      );
      if (existing.rows[0]) {
        const rawToken = decryptPairingToken(existing.rows[0].token_encrypted);
        if (rawToken) {
          await client.query('COMMIT');
          return res.json(buildPairingResponse(existing.rows[0], rawToken, hubUrls));
        }
      }
    } else {
      // Explicit regeneration: revoke ONLY unclaimed pending pairing sessions for
      // this store; already-paired devices and claimed sessions are never touched.
      await client.query(
        `UPDATE pairing_sessions
         SET revoked_at = now()
         WHERE store_id = $1 AND claimed_at IS NULL AND revoked_at IS NULL`,
        [req.user.store_id]
      );
    }

    const sessionId = crypto.randomUUID();
    const pairingCode = await generateUniquePairingCode(client);
    // 192 bits of cryptographically secure entropy in a compact 32-char base64url token.
    // Keeps QR code compact (~150 bytes instead of ~500 bytes) for reliable cross-device scanning.
    const rawToken = crypto.randomBytes(24).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const tokenEncrypted = encryptPairingToken(rawToken);
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);

    const inserted = await client.query(
      `INSERT INTO pairing_sessions (session_id, store_id, pairing_code, token, token_hash, token_encrypted, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [sessionId, req.user.store_id, pairingCode, tokenHash, tokenHash, tokenEncrypted, expiresAt]
    );

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details)
       VALUES ($1, $2, 'pairing_session_created', $3)`,
      [req.user.store_id, req.user.id || null, JSON.stringify({ session_id: sessionId, regenerated: forceNew })]
    );

    // Prune stale unclaimed expired pairing sessions (> 24h old) on the same connection
    await client.query(
      "DELETE FROM pairing_sessions WHERE expires_at < now() - interval '24 hours' AND claimed_at IS NULL"
    );

    await client.query('COMMIT');

    res.json(buildPairingResponse(inserted.rows[0], rawToken, hubUrls));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Pairing start error:', err);
    res.status(500).json({ error: 'Could not generate pairing session' });
  } finally {
    client.release();
  }
});

// DELETE /api/devices/pairing/:session_id — Explicitly revoke an unclaimed pairing QR session
router.delete('/pairing/:session_id', requireAuth, requireAdmin, async (req, res) => {
  const { rows } = await pool.query(
    `UPDATE pairing_sessions
     SET revoked_at = now()
     WHERE session_id = $1 AND store_id = $2 AND claimed_at IS NULL AND revoked_at IS NULL
     RETURNING session_id`,
    [String(req.params.session_id), req.user.store_id]
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Active pairing session not found' });
  }
  pool
    .query(
      "INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'pairing_session_revoked', $3)",
      [req.user.store_id, req.user.id || null, JSON.stringify({ session_id: rows[0].session_id })]
    )
    .catch(() => {});
  res.json({ ok: true, session_id: rows[0].session_id });
});

// GET /api/devices/pairing/status/:session_id — Check if device connected
router.get('/pairing/status/:session_id', requireAuth, requireAdmin, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT claimed_at, claimed_by_device_id, expires_at, revoked_at
     FROM pairing_sessions
     WHERE session_id = $1 AND store_id = $2`,
    [String(req.params.session_id), req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Pairing session not found' });

  const session = rows[0];
  const remainingMs = new Date(session.expires_at).getTime() - Date.now();
  const isExpired = remainingMs <= 0;

  res.json({
    claimed: Boolean(session.claimed_at),
    claimed_by: session.claimed_by_device_id,
    expired: isExpired,
    revoked: Boolean(session.revoked_at),
    remaining_seconds: Math.max(0, Math.floor(remainingMs / 1000)),
  });
});

// POST /api/devices/pairing/complete — Satellite device completes handshake atomically
router.post('/pairing/complete', pairingRateLimiter, async (req, res) => {
  const { pairing_code, token, device_id, device_name, device_type } = req.body;
  const cleanDeviceId = typeof device_id === 'string' ? device_id.trim().slice(0, 128) : '';
  if (!cleanDeviceId) {
    return res.status(400).json({ error: 'device_id is required' });
  }

  const cleanToken = typeof token === 'string' ? token.trim() : '';
  const cleanCode = pairing_code !== undefined && pairing_code !== null ? String(pairing_code).trim() : '';

  if (!cleanToken && !cleanCode) {
    return res.status(400).json({ error: 'A pairing QR token or 6-digit pairing code is required' });
  }

  if (!cleanToken && !PAIRING_CODE_REGEX.test(cleanCode)) {
    return res.status(400).json({ error: 'Pairing code must be a 6-digit number' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let candidateSession = null;

    if (cleanToken) {
      // 1. Primary path: compact opaque token matched via SHA-256 token_hash
      const presentedHash = hashToken(cleanToken);
      const byHash = await client.query(
        `SELECT * FROM pairing_sessions
         WHERE token_hash = $1
         FOR UPDATE`,
        [presentedHash]
      );

      if (byHash.rows[0]) {
        candidateSession = byHash.rows[0];
      } else {
        // 2. Legacy JWT pairing token compatibility (for older hubs/clients)
        try {
          const decoded = jwt.verify(cleanToken, JWT_SECRET, { algorithms: ['HS256'] });
          if (decoded.type === 'magida_pairing' && decoded.session_id) {
            const bySession = await client.query(
              'SELECT * FROM pairing_sessions WHERE session_id = $1 FOR UPDATE',
              [decoded.session_id]
            );
            candidateSession = bySession.rows[0] || null;
          }
        } catch {
          candidateSession = null;
        }
      }

      // Fail closed: if a token was explicitly provided and is invalid, never fall back to pairing_code
      if (!candidateSession) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Invalid, expired, or already used pairing QR code' });
      }

      // If both token and pairing_code were provided, ensure they refer to the same session
      if (cleanCode && candidateSession.pairing_code !== cleanCode) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Pairing QR payload mismatch' });
      }
    } else {
      // Manual 6-digit pairing code path
      const byCode = await client.query(
        `SELECT * FROM pairing_sessions
         WHERE pairing_code = $1 AND claimed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
         ORDER BY created_at DESC
         LIMIT 1
         FOR UPDATE`,
        [cleanCode]
      );
      candidateSession = byCode.rows[0] || null;
    }

    if (!candidateSession) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'Invalid, expired, or already used pairing code/token' });
    }

    if (candidateSession.revoked_at) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'This pairing QR code has been revoked. Please generate a new one.' });
    }

    if (candidateSession.claimed_at) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'This pairing code has already been used. Please generate a new one.' });
    }

    if (new Date(candidateSession.expires_at).getTime() <= Date.now()) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'Pairing session has expired. Please generate a new code.' });
    }

    // Atomic single-use claim guard (prevents TOCTOU double-claim race conditions)
    const claimRes = await client.query(
      `UPDATE pairing_sessions
       SET claimed_at = now(), claimed_by_device_id = $1, token_encrypted = NULL
       WHERE id = $2 AND claimed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       RETURNING id, store_id, session_id`,
      [cleanDeviceId, candidateSession.id]
    );
    if (!claimRes.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'Pairing session was already claimed or expired' });
    }

    // Prevent cross-tenant device hijacking: if another store already owns this
    // device_id, never overwrite their row — mint a fresh unique device_id for
    // this store instead.
    let finalDeviceId = cleanDeviceId;
    const ownerCheck = await client.query('SELECT store_id FROM devices WHERE device_id = $1 FOR UPDATE', [
      finalDeviceId,
    ]);
    if (ownerCheck.rows[0] && Number(ownerCheck.rows[0].store_id) !== Number(candidateSession.store_id)) {
      finalDeviceId = `dev-${crypto.randomBytes(8).toString('hex')}`;
    }

    // Mint cryptographically bound device token (unique jti + SHA-256 hash stored in devices)
    const deviceTokenPayload = {
      type: 'magida_device',
      jti: crypto.randomUUID(),
      device_id: finalDeviceId,
      store_id: candidateSession.store_id,
      created_at: Date.now(),
    };
    const deviceToken = jwt.sign(deviceTokenPayload, JWT_SECRET, { algorithm: 'HS256', expiresIn: '365d' });
    const deviceTokenHash = hashToken(deviceToken);

    const pairedFromIp = clientIp(req);
    const finalDeviceName = device_name
      ? String(device_name).trim().slice(0, 80)
      : `Till ${finalDeviceId.slice(-4)}`;
    const finalDeviceType = ['pos', 'tablet', 'phone', 'desktop'].includes(device_type) ? device_type : 'phone';

    await client.query(
      `INSERT INTO devices (device_id, store_id, device_name, device_type, device_token_hash, status, ip_address, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, now())
       ON CONFLICT (device_id) DO UPDATE SET
         device_name = EXCLUDED.device_name,
         device_type = EXCLUDED.device_type,
         device_token_hash = EXCLUDED.device_token_hash,
         status = 'active',
         ip_address = EXCLUDED.ip_address,
         last_seen_at = now()
       WHERE devices.store_id = EXCLUDED.store_id`,
      [finalDeviceId, candidateSession.store_id, finalDeviceName, finalDeviceType, deviceTokenHash, pairedFromIp]
    );

    await client.query(
      `INSERT INTO audit_logs (store_id, device_id, action, details)
       VALUES ($1, $2, 'device_paired', $3)`,
      [
        candidateSession.store_id,
        finalDeviceId,
        JSON.stringify({ session_id: candidateSession.session_id, device_name: finalDeviceName, ip: pairedFromIp }),
      ]
    );

    const storeRes = await client.query(
      'SELECT id, name, currency, address, phone, receipt_footer, momo_number, om_number, logo_url FROM stores WHERE id = $1',
      [candidateSession.store_id]
    );

    await client.query('COMMIT');

    res.json({
      ok: true,
      device_token: deviceToken,
      device_id: finalDeviceId,
      store: storeRes.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Pairing complete error:', err);
    res.status(500).json({ error: 'Pairing failed' });
  } finally {
    client.release();
  }
});

// GET /api/devices/staff-list — Retrieve active store staff for lock screen
router.get('/staff-list', async (req, res) => {
  const authHeader = req.headers.authorization;
  let storeId = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const verified = await verifyAccessToken(token);
    if (!verified.ok) {
      return res.status(verified.status).json({ error: verified.error });
    }
    storeId = verified.user.store_id;
  }

  if (!storeId) {
    const storeRes = await pool.query(
      "SELECT id FROM stores WHERE COALESCE(status, 'active') <> 'suspended' ORDER BY id ASC LIMIT 1"
    );
    if (storeRes.rows[0]) storeId = storeRes.rows[0].id;
  }

  if (!storeId) return res.json({ staff: [] });

  // Built-in accounts from older releases are not staff, and are retired once
  // the store has a real owner (lib/presetAccounts.js).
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
});

// GET /api/devices — List all devices (Admin only)
router.get('/', requireAuth, requireAdmin, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, device_id, device_name, device_type, status, ip_address, paired_at, last_seen_at
     FROM devices
     WHERE store_id = $1
     ORDER BY last_seen_at DESC`,
    [req.user.store_id]
  );
  res.json(rows);
});

// PATCH /api/devices/:id — Update device name or status
router.patch('/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid device ID' });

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
    [device_name ? String(device_name).trim().slice(0, 80) : null, status || null, id, req.user.store_id]
  );

  if (!rows[0]) return res.status(404).json({ error: 'Device not found' });
  res.json(rows[0]);
});

// DELETE /api/devices/:id — Revoke device access
router.delete('/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid device ID' });

  const { rows } = await pool.query(
    `UPDATE devices SET status = 'revoked'
     WHERE id = $1 AND store_id = $2
     RETURNING id, device_id, device_name, status`,
    [id, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Device not found' });
  res.json({ ok: true, device: rows[0] });
});

module.exports = wrapRouter(router);
