/**
 * FRONTEND AUTHENTICATION HARDENING VERIFICATION SUITE
 *
 * Executes the real `frontend/src/lib/api.ts` module via esbuild to verify:
 *  1. 401 on POST /auth/password ("Current password is incorrect") does NOT
 *     trigger onTokenRefresh or onAuthError (no accidental sign-out).
 *  2. 401 on POST /auth/password ("Token has been revoked") DOES trigger
 *     onAuthError so genuinely revoked sessions still terminate.
 *  3. 401 on POST /auth/login and POST /auth/pin-login never trigger session
 *     ejection or refresh recursion.
 *  4. Token rotation from /auth/password and /auth/pin is persisted across
 *     Settings, SellerSettings, and SetupWizard.
 *  5. Server logout revocation, offline session preservation, expired JWT
 *     boot rejection, multi-tab storage sync, and PWA shortcut routing.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'));
const FRONTEND = path.join(ROOT, 'frontend');
const SRC = path.join(FRONTEND, 'src');
const requireFromFrontend = createRequire(path.join(FRONTEND, 'package.json'));
const { build } = requireFromFrontend('esbuild');

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(String(k)) ? this.map.get(String(k)) : null;
  }
  setItem(k, v) {
    this.map.set(String(k), String(v));
  }
  removeItem(k) {
    this.map.delete(String(k));
  }
  clear() {
    this.map.clear();
  }
}

globalThis.localStorage = new MemoryStorage();
globalThis.sessionStorage = new MemoryStorage();

async function loadApiModule() {
  const res = await build({
    entryPoints: [path.join(SRC, 'lib/api.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    platform: 'neutral',
    logLevel: 'silent',
    define: { 'import.meta.env': JSON.stringify({ VITE_API_URL: '' }) },
  });
  const url = `data:text/javascript;base64,${Buffer.from(res.outputFiles[0].text).toString('base64')}`;
  return import(url);
}

let passed = 0;
let failed = 0;

async function check(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } catch (err) {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${label}`);
    console.log(`    \x1b[31m${err.message}\x1b[0m`);
  }
}

console.log('\n===============================================================');
console.log(' MAGIDA FRONTEND AUTH HARDENING SUITE');
console.log('===============================================================\n');

const apiMod = await loadApiModule();

await check('Wrong current password (401 on /auth/password) does NOT log the signed-in user out', async () => {
  localStorage.clear();
  localStorage.setItem('auth_token', 'valid-session-jwt');
  let authErrors = 0;
  let refreshes = 0;
  apiMod.onAuthError(() => authErrors++);
  apiMod.onTokenRefresh(async () => {
    refreshes++;
    return true;
  });
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: 'Current password is incorrect' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });

  await assert.rejects(
    () => apiMod.api.post('/auth/password', { current_password: 'wrong', new_password: 'newpassword123' }),
    (err) => err.status === 401 && /Current password is incorrect/i.test(err.message)
  );
  assert.strictEqual(authErrors, 0, 'Mistyping current password must NEVER trigger logout');
  assert.strictEqual(refreshes, 0, 'Mistyping current password must NEVER trigger token refresh');
  apiMod.onAuthError(null);
  apiMod.onTokenRefresh(null);
});

await check('Revoked JWT (401 "Token has been revoked" on /auth/password) DOES trigger logout', async () => {
  localStorage.clear();
  localStorage.setItem('auth_token', 'revoked-jwt');
  let authErrors = 0;
  apiMod.onAuthError(() => authErrors++);
  apiMod.onTokenRefresh(async () => false);
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: 'Token has been revoked' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });

  await assert.rejects(() => apiMod.api.post('/auth/password', { current_password: 'a', new_password: 'newpassword123' }));
  assert.strictEqual(authErrors, 1, 'Genuine token revocation on /auth/password must still sign user out');
  apiMod.onAuthError(null);
  apiMod.onTokenRefresh(null);
});

await check('401 on /auth/login and /auth/pin-login never trigger refresh or authErrorHandler', async () => {
  localStorage.clear();
  let authErrors = 0;
  let refreshes = 0;
  apiMod.onAuthError(() => authErrors++);
  apiMod.onTokenRefresh(async () => {
    refreshes++;
    return true;
  });
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: 'Invalid email or password' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });

  await assert.rejects(() => apiMod.api.post('/auth/login', { email: 'a@b.c', password: 'wrong' }));
  await assert.rejects(() => apiMod.api.post('/auth/pin-login', { user_id: 1, pin: '0000' }));
  assert.strictEqual(authErrors, 0);
  assert.strictEqual(refreshes, 0);
  apiMod.onAuthError(null);
  apiMod.onTokenRefresh(null);
});

await check('Settings, SellerSettings, and SetupWizard persist rotated tokens on password/PIN updates', () => {
  for (const rel of ['pages/admin/Settings.tsx', 'pages/pos/SellerSettings.tsx', 'pages/SetupWizard.tsx']) {
    const src = fs.readFileSync(path.join(SRC, rel), 'utf8');
    assert.match(src, /setToken\(/, `${rel} must store rotated bearer token after credential changes`);
  }
});

await check('auth.tsx revokes server token on logout, preserves offline sessions, checks JWT exp, and syncs tabs', () => {
  const src = fs.readFileSync(path.join(SRC, 'lib/auth.tsx'), 'utf8');
  assert.match(src, /\/auth\/logout/, 'Must call server-side /auth/logout best-effort on logout');
  assert.match(src, /if \(current\?\.offline\)/, 'Must preserve offline sessions on background 401');
  assert.match(src, /isJwtExpired\(/, 'Must reject expired JWTs on boot');
  assert.match(src, /addEventListener\('storage'/, 'Must synchronize sign-out across browser tabs');
  assert.match(src, /await setAdminPin\(/, 'claimAdminAccount must sync Admin PIN gate');
});

await check('PWA manifest shortcut points to valid /pos/my-sales route', () => {
  const viteCfg = fs.readFileSync(path.join(FRONTEND, 'vite.config.ts'), 'utf8');
  assert.match(viteCfg, /url:\s*'\/pos\/my-sales'/);
  assert.ok(!/url:\s*'\/pos\/sales'/.test(viteCfg), 'Broken /pos/sales shortcut must be fixed');
});

console.log('\n===============================================================');
if (failed === 0) {
  console.log(`\x1b[32m ALL ${passed} FRONTEND AUTH HARDENING CHECKS PASSED\x1b[0m`);
  console.log('===============================================================\n');
  process.exit(0);
} else {
  console.log(`\x1b[31m ${failed} FAILED\x1b[0m / ${passed + failed} checks`);
  process.exit(1);
}
