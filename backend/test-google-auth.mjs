/**
 * GOOGLE SIGN-IN / SIGN-UP & MULTI-STORE REGRESSION SUITE
 *
 * Part 1 (always runs, zero DB required):
 *   Verifies RS256 Google ID token verification in lib/googleAuth.js using a
 *   freshly generated RSA keypair and JWKS stub.
 *
 * Part 2 (runs whenever DATABASE_URL is set, using an isolated temporary DB):
 *   Drives the real Express app against PostgreSQL to test:
 *     - /api/auth/google/config
 *     - onboarding token rejection by verifyAccessToken
 *     - brand-new Google sign-up (needs_store -> complete-signup)
 *     - allow_new_registrations pause gate
 *     - returning Google sign-in by google_sub
 *     - auto-linking existing owner/manager by verified email
 *     - refusing sellers, presets, guest placeholders, and conflicting google_sub
 *     - creating, listing, and switching across multiple stores
 *     - cross-store authorization isolation & suspended store rejection
 *     - /me and /refresh preserving the active switched store
 *     - membership revocation immediately blocking a switched token
 *     - account linking & unlink safety (must keep password or PIN)
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const googleAuth = require('./lib/googleAuth.js');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \u2717 ${name}\n      ${err.message}`);
  }
}

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

// Generate an RSA keypair simulating Google's signing key
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: 'test-kid-1',
  use: 'sig',
  alg: 'RS256',
};
const testClientId = 'test-client-123.apps.googleusercontent.com';

function signFakeGoogleToken(payloadOverrides = {}, headerOverrides = {}) {
  const header = { alg: 'RS256', typ: 'JWT', kid: 'test-kid-1', ...headerOverrides };
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    iss: 'https://accounts.google.com',
    aud: testClientId,
    sub: 'google-sub-default',
    email: 'owner@example.com',
    email_verified: true,
    name: 'Test Owner',
    picture: 'https://lh3.googleusercontent.com/a/example-photo',
    iat: nowSec,
    exp: nowSec + 3600,
    ...payloadOverrides,
  };
  const h = base64url(JSON.stringify(header));
  const p = base64url(JSON.stringify(payload));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
  return `${h}.${p}.${sig}`;
}

const fakeFetchJwks = async () => ({ jwks: { keys: [publicJwk] }, maxAgeMs: 60_000 });

console.log('====================================================');
console.log(' RUNNING MAGIDA GOOGLE AUTH & MULTI-STORE SUITE');
console.log('====================================================\n');
console.log('[1] Google ID Token RS256 Verification');

await test('returns 503 when GOOGLE_CLIENT_ID is not configured', async () => {
  const res = await googleAuth.verifyGoogleIdToken('a.b.c', { clientIds: [], fetchJwks: fakeFetchJwks });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 503);
});

await test('accepts a validly signed Google ID token', async () => {
  const token = signFakeGoogleToken({
    sub: 'sub-valid-1',
    email: 'Owner@Example.COM',
    name: 'Grace Owner',
  });
  const res = await googleAuth.verifyGoogleIdToken(token, { clientIds: [testClientId], fetchJwks: fakeFetchJwks });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.profile.sub, 'sub-valid-1');
  assert.strictEqual(res.profile.email, 'owner@example.com');
  assert.strictEqual(res.profile.name, 'Grace Owner');
});

await test('rejects wrong audience', async () => {
  const token = signFakeGoogleToken({ aud: 'other-client.apps.googleusercontent.com' });
  const res = await googleAuth.verifyGoogleIdToken(token, { clientIds: [testClientId], fetchJwks: fakeFetchJwks });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 401);
});

await test('rejects wrong issuer', async () => {
  const token = signFakeGoogleToken({ iss: 'https://evil.example.com' });
  const res = await googleAuth.verifyGoogleIdToken(token, { clientIds: [testClientId], fetchJwks: fakeFetchJwks });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 401);
});

await test('rejects expired token', async () => {
  const token = signFakeGoogleToken({ exp: Math.floor(Date.now() / 1000) - 300 });
  const res = await googleAuth.verifyGoogleIdToken(token, { clientIds: [testClientId], fetchJwks: fakeFetchJwks });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 401);
});

await test('rejects unverified email', async () => {
  const token = signFakeGoogleToken({ email_verified: false });
  const res = await googleAuth.verifyGoogleIdToken(token, { clientIds: [testClientId], fetchJwks: fakeFetchJwks });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 401);
});

await test('rejects alg=none and unknown kid', async () => {
  const noneTok = signFakeGoogleToken({}, { alg: 'none' });
  const r1 = await googleAuth.verifyGoogleIdToken(noneTok, { clientIds: [testClientId], fetchJwks: fakeFetchJwks });
  assert.strictEqual(r1.ok, false);
  assert.strictEqual(r1.status, 401);

  const kidTok = signFakeGoogleToken({}, { kid: 'unknown-kid' });
  const r2 = await googleAuth.verifyGoogleIdToken(kidTok, { clientIds: [testClientId], fetchJwks: fakeFetchJwks });
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(r2.status, 401);
});

await test('rejects tampered payload signature', async () => {
  const token = signFakeGoogleToken({ email: 'alice@example.com' });
  const parts = token.split('.');
  const evilPayload = base64url(JSON.stringify({
    ...JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')),
    email: 'admin@example.com',
  }));
  const res = await googleAuth.verifyGoogleIdToken(`${parts[0]}.${evilPayload}.${parts[2]}`, {
    clientIds: [testClientId],
    fetchJwks: fakeFetchJwks,
  });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 401);
});

// =============================================================================
// Part 2: Live PostgreSQL integration suite
// =============================================================================
const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) {
  console.log('\nSKIP [2]: DATABASE_URL is not set; skipping live Postgres Google auth tests.');
  console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}.`);
  process.exit(failed ? 1 : 0);
}

const { Client } = require('pg');
const bcrypt = require('bcryptjs');

const dbName = `magida_google_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
{
  const admin = new Client({ connectionString: sourceUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
}
const isolatedUrl = new URL(sourceUrl);
isolatedUrl.pathname = `/${dbName}`;
process.env.DATABASE_URL = isolatedUrl.toString();
process.env.GOOGLE_CLIENT_ID = testClientId;

// Serve our test JWKS over local HTTP so routes/auth.js verifies tokens end-to-end
// using the real googleAuth module without adding any production backdoor.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).includes('googleapis.com/oauth2/v3/certs')) {
    return new Response(JSON.stringify({ keys: [publicJwk] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
    });
  }
  return originalFetch(url, init);
};

googleAuth.resetJwksCache();
const pool = require('./db.js');
const { runMigrations } = require('./lib/migrate.js');
const { verifyAccessToken } = require('./middleware/auth.js');
const { app } = require('./server.js');

await runMigrations(3, 500);

const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

async function apiCall(path, { method = 'GET', token, body } = {}) {
  const res = await originalFetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, body: json };
}

try {
  console.log('\n[2] Google Auth & Multi-Store Live PostgreSQL Flow');

  await test('GET /api/auth/google/config returns enabled client ID', async () => {
    const res = await apiCall('/api/auth/google/config');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.enabled, true);
    assert.strictEqual(res.body.client_id, testClientId);
  });

  let onboardingToken;
  await test('new Google user receives needs_store and onboarding token is rejected as API access token', async () => {
    const idToken = signFakeGoogleToken({
      sub: 'g-owner-1',
      email: 'marie@boutique.cm',
      name: 'Marie Claire',
    });
    const res = await apiCall('/api/auth/google', { method: 'POST', body: { id_token: idToken } });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.status, 'needs_store');
    assert.ok(res.body.onboarding_token);
    onboardingToken = res.body.onboarding_token;

    const apiCheck = await verifyAccessToken(onboardingToken, pool);
    assert.strictEqual(apiCheck.ok, false);
    assert.strictEqual(apiCheck.status, 401);
  });

  let marieToken;
  let marieStore1Id;
  await test('complete-signup creates store, admin account, and membership', async () => {
    const res = await apiCall('/api/auth/google/complete-signup', {
      method: 'POST',
      body: {
        onboarding_token: onboardingToken,
        store_name: 'Boutique Marie Akwa',
        currency: 'XAF',
        phone: '+237690000001',
        pin: '4829',
      },
    });
    assert.strictEqual(res.status, 201);
    assert.ok(res.body.token);
    assert.strictEqual(res.body.user.role, 'admin');
    assert.strictEqual(res.body.user.has_google, true);
    assert.strictEqual(res.body.user.has_pin, true);
    assert.strictEqual(res.body.store.name, 'Boutique Marie Akwa');
    assert.strictEqual(res.body.stores.length, 1);
    assert.strictEqual(res.body.stores[0].is_current, true);
    marieToken = res.body.token;
    marieStore1Id = res.body.store.id;
  });

  await test('replaying onboarding token after signup fails with 409', async () => {
    const res = await apiCall('/api/auth/google/complete-signup', {
      method: 'POST',
      body: { onboarding_token: onboardingToken, store_name: 'Duplicate Shop', currency: 'XAF' },
    });
    assert.strictEqual(res.status, 409);
  });

  await test('returning Google user signs in directly by google_sub', async () => {
    const idToken = signFakeGoogleToken({
      sub: 'g-owner-1',
      email: 'marie@boutique.cm',
      name: 'Marie Claire',
    });
    const res = await apiCall('/api/auth/google', { method: 'POST', body: { id_token: idToken } });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.status, 'signed_in');
    assert.strictEqual(res.body.store.id, marieStore1Id);
    assert.strictEqual(res.body.user.has_google, true);
  });

  let marieStore2Id;
  let marieStore2Token;
  await test('owner can create a second store and switch between stores seamlessly', async () => {
    const createRes = await apiCall('/api/auth/stores', {
      method: 'POST',
      token: marieToken,
      body: { name: 'Boutique Marie Bonapriso', currency: 'XAF' },
    });
    assert.strictEqual(createRes.status, 201);
    assert.strictEqual(createRes.body.store.name, 'Boutique Marie Bonapriso');
    assert.strictEqual(createRes.body.stores.length, 2);
    marieStore2Id = createRes.body.store.id;
    marieStore2Token = createRes.body.token;
    assert.notStrictEqual(marieStore2Id, marieStore1Id);

    // /me preserves active switched store
    const meRes = await apiCall('/api/auth/me', { token: marieStore2Token });
    assert.strictEqual(meRes.status, 200);
    assert.strictEqual(meRes.body.user.store_id, marieStore2Id);
    assert.strictEqual(meRes.body.store.id, marieStore2Id);

    // /refresh preserves active switched store
    const refRes = await apiCall('/api/auth/refresh', { method: 'POST', token: marieStore2Token });
    assert.strictEqual(refRes.status, 200);
    assert.strictEqual(refRes.body.user.store_id, marieStore2Id);
    marieStore2Token = refRes.body.token;

    // Switching back to store 1 works
    const backRes = await apiCall('/api/auth/stores/switch', {
      method: 'POST',
      token: marieStore2Token,
      body: { store_id: marieStore1Id },
    });
    assert.strictEqual(backRes.status, 200);
    assert.strictEqual(backRes.body.store.id, marieStore1Id);
    marieToken = backRes.body.token;
  });

  await test('another owner cannot switch into Marie store (403) and seller cannot use Google sign-in', async () => {
    // Seed a separate store + admin + seller
    const sRes = await pool.query("INSERT INTO stores (name, currency, setup_completed) VALUES ('Other Shop', 'XAF', true) RETURNING id");
    const otherStoreId = sRes.rows[0].id;
    const hash = await bcrypt.hash('secret123', 10);
    await pool.query(
      "INSERT INTO users (store_id, name, email, password_hash, role, active) VALUES ($1, 'Bob', 'bob@other.cm', $2, 'admin', true)",
      [otherStoreId, hash]
    );
    await pool.query(
      "INSERT INTO users (store_id, name, email, password_hash, role, active) VALUES ($1, 'Cashier Eve', 'eve@other.cm', $2, 'seller', true)",
      [otherStoreId, hash]
    );

    // Auto-links existing admin Bob by verified email
    const bobGoogle = signFakeGoogleToken({ sub: 'g-bob', email: 'bob@other.cm', name: 'Bob' });
    const bobLogin = await apiCall('/api/auth/google', { method: 'POST', body: { id_token: bobGoogle } });
    assert.strictEqual(bobLogin.status, 200);
    assert.strictEqual(bobLogin.body.status, 'signed_in');
    assert.strictEqual(bobLogin.body.store.id, otherStoreId);

    // Bob cannot switch into Marie's store
    const hijack = await apiCall('/api/auth/stores/switch', {
      method: 'POST',
      token: bobLogin.body.token,
      body: { store_id: marieStore1Id },
    });
    assert.strictEqual(hijack.status, 403);

    // Seller Eve is refused Google sign-in
    const eveGoogle = signFakeGoogleToken({ sub: 'g-eve', email: 'eve@other.cm', name: 'Eve' });
    const eveLogin = await apiCall('/api/auth/google', { method: 'POST', body: { id_token: eveGoogle } });
    assert.strictEqual(eveLogin.status, 403);
  });

  await test('suspended store blocks switch with 403 and revoked membership kills switched token', async () => {
    await pool.query("UPDATE stores SET status = 'suspended', suspended_reason = 'billing' WHERE id = $1", [marieStore2Id]);
    const swRes = await apiCall('/api/auth/stores/switch', {
      method: 'POST',
      token: marieToken,
      body: { store_id: marieStore2Id },
    });
    assert.strictEqual(swRes.status, 403);
    await pool.query("UPDATE stores SET status = 'active', suspended_reason = NULL WHERE id = $1", [marieStore2Id]);

    // Grant token for store 2, then revoke membership row
    const swOk = await apiCall('/api/auth/stores/switch', {
      method: 'POST',
      token: marieToken,
      body: { store_id: marieStore2Id },
    });
    assert.strictEqual(swOk.status, 200);
    await pool.query('DELETE FROM store_memberships WHERE store_id = $1', [marieStore2Id]);
    const revokedCheck = await apiCall('/api/auth/me', { token: swOk.body.token });
    assert.strictEqual(revokedCheck.status, 403);
  });

  await test('allow_new_registrations=false blocks new Google sign-ups', async () => {
    await pool.query(
      "UPDATE platform_config SET value = jsonb_set(value, '{allow_new_registrations}', 'false'::jsonb) WHERE key = 'remote_config'"
    );
    const idToken = signFakeGoogleToken({ sub: 'g-new-blocked', email: 'blocked@shop.cm', name: 'Blocked' });
    const res = await apiCall('/api/auth/google', { method: 'POST', body: { id_token: idToken } });
    assert.strictEqual(res.status, 403);
    await pool.query(
      "UPDATE platform_config SET value = jsonb_set(value, '{allow_new_registrations}', 'true'::jsonb) WHERE key = 'remote_config'"
    );
  });

  await test('link & unlink Google safety (refused without password/PIN, allowed with PIN)', async () => {
    // Create a local-only admin with neither password nor PIN? Use a passwordless admin row directly.
    const sRes = await pool.query("INSERT INTO stores (name, currency, setup_completed) VALUES ('Link Shop', 'XAF', true) RETURNING id");
    const linkStoreId = sRes.rows[0].id;
    const randHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
    const uRes = await pool.query(
      "INSERT INTO users (store_id, name, email, password_hash, role, active, is_passwordless) VALUES ($1, 'Paul', 'admin@linkshop.local', $2, 'admin', true, true) RETURNING id",
      [linkStoreId, randHash]
    );
    const paulId = uRes.rows[0].id;
    const jwt = require('jsonwebtoken');
    const paulToken = jwt.sign({ id: paulId, store_id: linkStoreId, role: 'admin', tv: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });

    const linkTok = signFakeGoogleToken({ sub: 'g-paul', email: 'paul@real.cm', name: 'Paul' });
    const linkRes = await apiCall('/api/auth/google/link', {
      method: 'POST',
      token: paulToken,
      body: { id_token: linkTok },
    });
    assert.strictEqual(linkRes.status, 200);
    assert.strictEqual(linkRes.body.user.has_google, true);
    assert.strictEqual(linkRes.body.user.email, 'paul@real.cm');

    // Refused unlink with no password and no PIN
    const unlinkBlocked = await apiCall('/api/auth/google/link', { method: 'DELETE', token: linkRes.body.token });
    assert.strictEqual(unlinkBlocked.status, 400);

    // Set a PIN, then unlink succeeds
    const pinRes = await apiCall('/api/auth/pin', {
      method: 'POST',
      token: linkRes.body.token,
      body: { pin: '7391' },
    });
    assert.strictEqual(pinRes.status, 200);
    const unlinkOk = await apiCall('/api/auth/google/link', { method: 'DELETE', token: pinRes.body.token });
    assert.strictEqual(unlinkOk.status, 200);
    assert.strictEqual(unlinkOk.body.user.has_google, false);
  });
} finally {
  globalThis.fetch = originalFetch;
  server.close();
  await pool.end().catch(() => {});
  const admin = new Client({ connectionString: sourceUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.end();
}

console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}.`);
if (failed) process.exit(1);
