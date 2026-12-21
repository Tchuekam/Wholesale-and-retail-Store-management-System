/**
 * Zero-dependency Google Identity Services (ID token) verification.
 *
 * Verifies Google-signed RS256 ID tokens (`credential` JWTs) against Google's
 * public JWKS endpoint (`https://www.googleapis.com/oauth2/v3/certs`) using
 * Node's built-in `crypto` and `fetch`.
 */

const crypto = require('crypto');

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const VALID_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const CLOCK_SKEW_SECONDS = 60;
const MIN_REFRESH_INTERVAL_MS = 10_000;
const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000;

let jwksCache = {
  keys: new Map(), // kid -> crypto.KeyObject
  expiresAt: 0,
  lastFetchedAt: 0,
};

/**
 * Returns configured Google OAuth client IDs (supports comma-separated list,
 * e.g. Web + Android OAuth client IDs sharing the same project).
 */
function getGoogleClientIds() {
  const raw = process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_IDS || '';
  return raw
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

function getPublicGoogleClientId() {
  return getGoogleClientIds()[0] || null;
}

function isGoogleAuthEnabled() {
  return getGoogleClientIds().length > 0;
}

function decodeJwtPart(part) {
  const padded = part.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return JSON.parse(Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8'));
}

function parseMaxAgeMs(cacheControlHeader) {
  if (!cacheControlHeader) return DEFAULT_CACHE_TTL_MS;
  const match = String(cacheControlHeader).match(/max-age=(\d+)/i);
  if (!match) return DEFAULT_CACHE_TTL_MS;
  const seconds = Math.max(60, Math.min(24 * 60 * 60, parseInt(match[1], 10) || 3600));
  return seconds * 1000;
}

function buildKeyMap(jwks) {
  const map = new Map();
  if (!jwks || !Array.isArray(jwks.keys)) return map;
  for (const jwk of jwks.keys) {
    if (!jwk || jwk.kty !== 'RSA' || !jwk.kid || !jwk.n || !jwk.e) continue;
    try {
      const keyObj = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      map.set(jwk.kid, keyObj);
    } catch {
      // Ignore malformed JWK entries
    }
  }
  return map;
}

async function defaultFetchJwks() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(GOOGLE_JWKS_URL, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Google JWKS HTTP ${res.status}`);
    }
    const jwks = await res.json();
    const maxAgeMs = parseMaxAgeMs(res.headers.get('cache-control'));
    return { jwks, maxAgeMs };
  } finally {
    clearTimeout(timeout);
  }
}

async function getGoogleKey(kid, fetchJwksImpl) {
  // Custom fetcher (used in unit tests) bypasses global cache.
  if (fetchJwksImpl) {
    const { jwks } = await fetchJwksImpl();
    const map = buildKeyMap(jwks);
    return map.get(kid) || null;
  }

  const now = Date.now();
  if (now < jwksCache.expiresAt && jwksCache.keys.has(kid)) {
    return jwksCache.keys.get(kid);
  }

  if (now - jwksCache.lastFetchedAt < MIN_REFRESH_INTERVAL_MS && jwksCache.keys.size > 0) {
    return jwksCache.keys.get(kid) || null;
  }

  const { jwks, maxAgeMs } = await defaultFetchJwks();
  const map = buildKeyMap(jwks);
  if (map.size > 0) {
    jwksCache = {
      keys: map,
      expiresAt: now + maxAgeMs,
      lastFetchedAt: now,
    };
  }
  return jwksCache.keys.get(kid) || null;
}

/**
 * Verify a Google ID token (`credential` returned by Google Identity Services).
 *
 * Returns `{ ok: true, profile: { sub, email, name, picture } }` or
 * `{ ok: false, status, error }`.
 */
async function verifyGoogleIdToken(idToken, opts = {}) {
  const clientIds = Array.isArray(opts.clientIds) ? opts.clientIds : getGoogleClientIds();
  if (clientIds.length === 0) {
    return {
      ok: false,
      status: 503,
      error: 'Google Sign-In is not configured on this server (missing GOOGLE_CLIENT_ID).',
    };
  }

  if (typeof idToken !== 'string' || !idToken.trim()) {
    return { ok: false, status: 400, error: 'Google ID token is required' };
  }

  const parts = idToken.trim().split('.');
  if (parts.length !== 3) {
    return { ok: false, status: 401, error: 'Invalid Google ID token format' };
  }

  let header;
  let payload;
  let signature;
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
    signature = Buffer.from(parts[2], 'base64url');
  } catch {
    return { ok: false, status: 401, error: 'Malformed Google ID token' };
  }

  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return { ok: false, status: 401, error: 'Unsupported Google ID token signature' };
  }

  let publicKey;
  try {
    publicKey = await getGoogleKey(header.kid, opts.fetchJwks);
  } catch (err) {
    console.error('[googleAuth] Failed to fetch Google JWKS:', err.message);
    return { ok: false, status: 503, error: 'Could not verify Google credentials right now. Please try again.' };
  }

  if (!publicKey) {
    return { ok: false, status: 401, error: 'Google signing key not recognized' };
  }

  const signedContent = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
  let validSig = false;
  try {
    validSig = crypto.verify('RSA-SHA256', signedContent, publicKey, signature);
  } catch {
    validSig = false;
  }
  if (!validSig) {
    return { ok: false, status: 401, error: 'Invalid Google ID token signature' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!VALID_ISSUERS.has(payload?.iss)) {
    return { ok: false, status: 401, error: 'Invalid Google token issuer' };
  }
  if (!clientIds.includes(payload?.aud)) {
    return { ok: false, status: 401, error: 'Google token audience mismatch' };
  }
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS < nowSec) {
    return { ok: false, status: 401, error: 'Google sign-in token expired. Please try again.' };
  }
  if (typeof payload.nbf === 'number' && payload.nbf - CLOCK_SKEW_SECONDS > nowSec) {
    return { ok: false, status: 401, error: 'Google sign-in token is not yet valid' };
  }

  const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
  if (!emailVerified || typeof payload.email !== 'string' || !payload.email.trim()) {
    return { ok: false, status: 401, error: 'Your Google account email must be verified' };
  }
  if (typeof payload.sub !== 'string' || !payload.sub.trim()) {
    return { ok: false, status: 401, error: 'Google account identifier missing' };
  }

  const email = payload.email.trim().toLowerCase();
  const fallbackName = email.split('@')[0] || 'Store Owner';
  const name = typeof payload.name === 'string' && payload.name.trim()
    ? payload.name.trim().slice(0, 120)
    : fallbackName.slice(0, 120);
  const picture = typeof payload.picture === 'string' && /^https:\/\//i.test(payload.picture.trim())
    ? payload.picture.trim().slice(0, 512)
    : null;

  return {
    ok: true,
    profile: {
      sub: payload.sub.trim().slice(0, 128),
      email,
      name,
      picture,
    },
  };
}

function resetJwksCache() {
  jwksCache = { keys: new Map(), expiresAt: 0, lastFetchedAt: 0 };
}

module.exports = {
  getGoogleClientIds,
  getPublicGoogleClientId,
  isGoogleAuthEnabled,
  verifyGoogleIdToken,
  resetJwksCache,
};
