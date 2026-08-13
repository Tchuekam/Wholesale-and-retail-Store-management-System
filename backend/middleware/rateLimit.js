/**
 * In-memory sliding window rate-limiter middleware (zero extra npm dependencies).
 * Protects auth endpoints against brute-force password guessing and CPU exhaustion attacks.
 *
 * Plain CommonJS: this file is loaded by Node directly, never compiled, so it
 * must not carry type annotations.
 */

function createRateLimiter(options) {
  const { windowMs, max, message = 'Too many requests. Please try again later.' } = options;
  /** @type {Record<string, { count: number, resetTime: number }>} */
  const store = {};

  // Periodically clean up expired entries every 10 minutes. Unref'd so a stray
  // timer can never hold the process open on shutdown.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const ip in store) {
      if (store[ip].resetTime < now) {
        delete store[ip];
      }
    }
  }, 10 * 60 * 1000);
  if (typeof sweep.unref === 'function') sweep.unref();

  return (req, res, next) => {
    const ip = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown-ip';
    const now = Date.now();

    if (!store[ip] || store[ip].resetTime < now) {
      store[ip] = {
        count: 1,
        resetTime: now + windowMs,
      };
      return next();
    }

    store[ip].count += 1;

    if (store[ip].count > max) {
      const retryAfterSeconds = Math.ceil((store[ip].resetTime - now) / 1000);
      res.setHeader('Retry-After', retryAfterSeconds);
      return res.status(429).json({ error: message, retryAfterSeconds });
    }

    next();
  };
}

/** Rate limiter specifically for login attempts: 10 tries per 15 minutes per IP */
const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many sign-in attempts. Please try again in 15 minutes.',
});

module.exports = {
  createRateLimiter,
  loginRateLimiter,
};
