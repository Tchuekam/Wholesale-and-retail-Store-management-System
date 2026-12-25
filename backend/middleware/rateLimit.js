/**
 * In-memory sliding window rate-limiter middleware (zero extra npm dependencies).
 * Protects auth, pairing, and public telemetry endpoints against brute-force
 * password guessing, PIN enumeration, pairing sweeps, and DB flooding.
 */

const MAX_STORE_ENTRIES = 50_000;

/**
 * The address a request came from, for rate limiting and audit logs.
 *
 * This deliberately reads `req.ip` and never the raw `X-Forwarded-For` header.
 * The header is whatever the client chose to send, so keying a limiter on it
 * let anyone sidestep every limit by sending a different value per request.
 * `req.ip` honours Express's `trust proxy` setting (see server.js): behind
 * Railway or another proxy it is the address that proxy saw, and on a LAN Hub
 * with no proxy it is the socket's peer address.
 */
function clientIp(req) {
  return req?.ip || req?.socket?.remoteAddress || null;
}

function extractClientIp(req) {
  return clientIp(req) || 'unknown-ip';
}

/**
 * `keyGenerator(req)` chooses what is counted (default: the client address).
 * Authenticated, per-user limits should key on the signed-in user: mobile
 * carriers put many customers behind one shared address (carrier-grade NAT),
 * and an address-keyed limit would let one shop exhaust another's allowance.
 */
function createRateLimiter(options) {
  const { windowMs, max, message = 'Too many requests. Please try again later.', keyGenerator = null } = options;
  /** @type {Map<string, { count: number, resetTime: number }>} */
  const store = new Map();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of store.entries()) {
      if (entry.resetTime < now) {
        store.delete(ip);
      }
    }
  }, 5 * 60 * 1000);
  if (typeof sweep.unref === 'function') sweep.unref();

  return (req, res, next) => {
    const ip = (typeof keyGenerator === 'function' && keyGenerator(req)) || extractClientIp(req);
    const now = Date.now();

    const current = store.get(ip);
    if (!current || current.resetTime < now) {
      // Bound memory even under spoofed-IP floods
      if (store.size >= MAX_STORE_ENTRIES) {
        for (const [k, v] of store.entries()) {
          if (v.resetTime < now) store.delete(k);
        }
        if (store.size >= MAX_STORE_ENTRIES) {
          const oldestKey = store.keys().next().value;
          if (oldestKey !== undefined) store.delete(oldestKey);
        }
      }
      store.set(ip, {
        count: 1,
        resetTime: now + windowMs,
      });
      return next();
    }

    current.count += 1;

    if (current.count > max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((current.resetTime - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({ error: message, retryAfterSeconds });
    }

    next();
  };
}

/** Rate limiter for password and PIN login: 15 attempts per 15 minutes per IP */
const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many sign-in attempts. Please try again in 15 minutes.',
});

/** Rate limiter for guest-session bootstrap: 15 attempts per 15 minutes per IP */
const guestSessionRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many guest session requests. Please try again shortly.',
});

/** Rate limiter for password/PIN changes & account claim: 10 attempts per 15 minutes per IP */
const passwordChangeRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many security update attempts. Please try again later.',
});

/**
 * Rate limiter for cashier profile entry.
 *
 * Seller entry carries no credential by design, so the limit is what stands
 * between it and someone enumerating seller tokens from the shop's wifi. It is
 * generous enough for a real till — shift changes, a device passed between two
 * cashiers — and far too tight to sweep a staff list.
 */
const sellerEntryRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 20,
  message: 'Too many till sessions opened from this device. Please try again shortly.',
});

/** Rate limiter for device pairing handshakes: 10 attempts per 5 minutes per IP */
const pairingRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 10,
  message: 'Too many device pairing attempts. Please try again in 5 minutes.',
});

/** Rate limiter for creating pairing QR sessions: 30 per 5 minutes per IP */
const pairingStartRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 30,
  message: 'Too many pairing QR code requests. Please wait a moment.',
});

/** Rate limiter for public telemetry ingestion: 120 events per 5 minutes per IP */
const telemetryRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 120,
  message: 'Telemetry rate limit exceeded.',
});

/** Rate limiter for Google Sign-In / Sign-Up & store creation: 20 attempts per 15 minutes per IP */
const googleAuthRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many Google sign-in attempts. Please try again in 15 minutes.',
});

module.exports = {
  clientIp,
  createRateLimiter,
  loginRateLimiter,
  googleAuthRateLimiter,
  guestSessionRateLimiter,
  passwordChangeRateLimiter,
  sellerEntryRateLimiter,
  pairingRateLimiter,
  pairingStartRateLimiter,
  telemetryRateLimiter,
};
