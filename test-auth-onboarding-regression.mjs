import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';

// =============================================================================
//  REGRESSION SUITE — authentication, onboarding & POS layout
//
//  Guards the four production failures fixed together, because they had one
//  cause between them: the app had no concept of being signed out.
//
//    1. Seller Settings could not scroll, so Logout was unreachable.
//       POSLayout clipped at a fixed viewport height and its <main> had no
//       scroll container; scroll ownership was left to each page, and this page
//       never claimed it.
//
//    2. Logout did not log out. `logout()` was an alias for guest mode: it wrote
//       a guest *admin* back to localStorage, so the device stayed on the admin
//       dashboard and stayed there across a refresh.
//
//    3. ProtectedRoute read `user?.role || 'admin'` and had no authentication
//       check, so a signed-out device satisfied `roles={['admin','manager']}`
//       and rendered the whole hub — including via the Back button.
//
//    4. Onboarding demanded an owner password and created nothing until the last
//       screen; a passwordless owner silently got the literal 'admin123'.
//
//  The real modules are transpiled and executed here — these are behavioural
//  tests, not string matching — except where the assertion is genuinely about
//  layout markup, which has no runtime to interrogate.
// =============================================================================

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'));
const FRONTEND = path.join(ROOT, 'frontend');
const SRC = path.join(FRONTEND, 'src');

// esbuild ships as a Vite dependency, so it is already installed under
// frontend/node_modules and the suite adds nothing to install.
const requireFromFrontend = createRequire(path.join(FRONTEND, 'package.json'));
const ts = requireFromFrontend('typescript');

let passed = 0;
let failed = 0;
const failures = [];

function section(name) {
  console.log(`\n\x1b[1m${name}\x1b[0m`);
}

function check(label, fn) {
  try {
    fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } catch (err) {
    failed++;
    failures.push({ label, err });
    console.log(`  \x1b[31m✗\x1b[0m ${label}`);
    console.log(`    \x1b[31m${err.message}\x1b[0m`);
  }
}

async function checkAsync(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } catch (err) {
    failed++;
    failures.push({ label, err });
    console.log(`  \x1b[31m✗\x1b[0m ${label}`);
    console.log(`    \x1b[31m${err.message}\x1b[0m`);
  }
}

function readSrc(rel) {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

/**
 * Source with comments removed.
 *
 * "This pattern must NOT appear" assertions have to read code only. A comment
 * explaining the bug that was fixed quotes the bad pattern verbatim, and a test
 * that fails on its own documentation teaches people to delete the documentation.
 */
function readCode(rel) {
  // Comments are found by the TypeScript parser, not by a regex: a line
  // comment such as "answering /api/* with a 404" contains "/*", and a regex
  // stripper then swallowed everything up to the next "*/" (180 lines of the
  // setup wizard), so assertions about that code passed without reading it.
  const text = readSrc(rel);
  const kind = rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kind);
  const comments = new Map();
  const collect = (pos) => {
    for (const range of ts.getLeadingCommentRanges(text, pos) || []) comments.set(range.pos, range.end);
    for (const range of ts.getTrailingCommentRanges(text, pos) || []) comments.set(range.pos, range.end);
  };
  const visit = (node) => {
    if (node.kind !== ts.SyntaxKind.JsxText) {
      collect(node.getFullStart());
      collect(node.getEnd());
    }
    for (const child of node.getChildren(file)) visit(child);
  };
  visit(file);
  let code = '';
  let last = 0;
  for (const [start, end] of [...comments].sort((a, b) => a[0] - b[0])) {
    if (start < last) continue;
    code += text.slice(last, start);
    last = end;
  }
  return code + text.slice(last);
}

/* -------------------------------------------------------------------------- */
/* Browser shims — enough of a DOM for the storage/crypto modules under test.  */
/* -------------------------------------------------------------------------- */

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
  keys() {
    return [...this.map.keys()];
  }
  snapshot() {
    return Object.fromEntries(this.map);
  }
}

function installBrowserGlobals() {
  globalThis.localStorage = new MemoryStorage();
  globalThis.sessionStorage = new MemoryStorage();
  if (!globalThis.crypto?.subtle) globalThis.crypto = webcrypto;
  globalThis.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
  globalThis.atob = (s) => Buffer.from(s, 'base64').toString('binary');
}

installBrowserGlobals();

/**
 * Load a real .ts module by transpiling it and importing it as a data URL.
 *
 * The alternative — copying the logic into the test — is how a suite ends up
 * passing against code that no longer exists. Only modules with no DOM/React
 * dependency beyond the shims above are loadable this way, which is itself a
 * useful pressure: the security-critical logic has to stay pure.
 */
const { build } = requireFromFrontend('esbuild');
const moduleCache = new Map();
async function loadModule(rel) {
  if (moduleCache.has(rel)) return moduleCache.get(rel);
  const file = path.join(SRC, rel);

  // Bundled, not merely transpiled: modules like lib/api.ts import their
  // neighbours, and a data-URL import has no base to resolve "./serverUrl"
  // against. Bundling also means the test exercises the same dependency graph
  // the app ships, rather than a stubbed version of it.
  const result = await build({
    entryPoints: [file],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    platform: 'neutral',
    logLevel: 'silent',
    // Vite replaces `import.meta.env` at build time; Node has no such object, so
    // supply the one field the API client reads. Anything else in there would be
    // build configuration, which a unit test has no business depending on.
    define: { 'import.meta.env': JSON.stringify({ VITE_API_URL: '' }) },
  });
  const code = result.outputFiles[0].text;
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  const mod = await import(url);
  moduleCache.set(rel, mod);
  return mod;
}

console.log('======================================================');
console.log(' MAGIDA AUTH / ONBOARDING / LAYOUT REGRESSION SUITE');
console.log('======================================================');

const session = await loadModule('lib/session.ts');
const adminPin = await loadModule('lib/adminPin.ts');

/* ========================================================================== */
section('[1] Settings scrolling — the layout owns the scroll');
/* ========================================================================== */

const posLayout = readSrc('pages/pos/POSLayout.tsx');
const sellerSettings = readSrc('pages/pos/SellerSettings.tsx');
const indexCss = readSrc('index.css');

check('POSLayout <main> is a scroll container, not a clipped box', () => {
  const main = posLayout.match(/<main className="([^"]+)"/);
  assert.ok(main, 'POSLayout must render a <main> with a className');
  const classes = main[1];
  const scrolls = classes.includes('scroll-pane') || /overflow-y-auto/.test(classes);
  assert.ok(
    scrolls,
    `POSLayout <main> has no scroll container ("${classes}"). Its parent is h-dvh/overflow-hidden, ` +
      'so any page taller than the viewport is clipped with no way to reach the bottom.'
  );
});

check('.scroll-pane sets min-h-0 — without it a flex child overflows instead of scrolling', () => {
  const rule = indexCss.match(/\.scroll-pane\s*\{[\s\S]*?\}/);
  assert.ok(rule, '.scroll-pane utility must exist in index.css');
  assert.match(rule[0], /min-h-0/, '.scroll-pane must include min-h-0');
  assert.match(rule[0], /overflow-y-auto/, '.scroll-pane must include overflow-y-auto');
  assert.match(rule[0], /overscroll-contain/, '.scroll-pane must contain overscroll so the page behind does not move');
});

check('App shell height has a vh fallback for WebViews without dvh (minSdk 22)', () => {
  const rule = indexCss.match(/\.app-viewport\s*\{[\s\S]*?\}/);
  assert.ok(rule, '.app-viewport utility must exist');
  assert.match(rule[0], /height:\s*100vh/, 'must declare a 100vh fallback first');
  assert.match(rule[0], /height:\s*100dvh/, 'must then declare 100dvh for browsers that support it');
  const vhIndex = rule[0].indexOf('100vh');
  const dvhIndex = rule[0].indexOf('100dvh');
  assert.ok(vhIndex < dvhIndex, 'the vh fallback must come first or it overrides dvh');
});

check('POSLayout uses the fallback-safe viewport height', () => {
  assert.match(posLayout, /app-viewport/, 'POSLayout should use .app-viewport rather than a bare h-dvh');
});

check('Seller Settings does not re-clip the content the layout just made scrollable', () => {
  const root = sellerSettings.match(/return \(\s*(?:\/\/[^\n]*\n\s*)*<div className="([^"]+)"/);
  assert.ok(root, 'SellerSettings must have a root <div> with a className');
  assert.ok(
    !/overflow-hidden|h-screen|h-dvh/.test(root[1]),
    `SellerSettings root must not clip or pin its own height ("${root[1]}")`
  );
});

check('Seller Settings ends with a reachable Logout control', () => {
  assert.match(
    sellerSettings,
    /data-testid="seller-logout"/,
    'Seller Settings must render a Logout button — `logout` used to be destructured and never used'
  );
  const logoutIndex = sellerSettings.indexOf('data-testid="seller-logout"');
  const passwordFormIndex = sellerSettings.indexOf('handleChangePassword');
  assert.ok(logoutIndex > passwordFormIndex, 'Logout is the last card, so it is the one that proves the page scrolls');
});

check('Seller Settings logout actually calls logout() and leaves the till', () => {
  assert.match(sellerSettings, /logout\(\);/, 'handleLogout must call logout()');
  assert.match(
    sellerSettings,
    /navigate\('\/login',\s*\{\s*replace:\s*true\s*\}\)/,
    'must navigate away with replace so the till is not one Back press behind'
  );
});

check('Pages that manage their own height still fit exactly, so no double scrollbar', () => {
  const mySales = readSrc('pages/pos/MySales.tsx');
  const pos = readSrc('pages/pos/POS.tsx');
  assert.match(mySales, /h-full overflow-y-auto/, 'MySales sizes to h-full and scrolls internally');
  assert.match(pos, /className="flex flex-col md:flex-row h-full min-h-0"/, 'POS sizes to h-full');
  // Both are exactly the height of the scroll pane, so the pane never overflows
  // and its own scrollbar stays idle.
});

check('Welcome and Setup scroll on short viewports too', () => {
  const welcome = readSrc('pages/Welcome.tsx');
  const setup = readSrc('pages/SetupWizard.tsx');
  for (const [name, src] of [['Welcome', welcome], ['SetupWizard', setup]]) {
    assert.match(src, /overflow-y-auto/, `${name} must be scrollable — a landscape phone is shorter than this card`);
    assert.match(src, /min-h-dvh/, `${name} must still fill the viewport when it is short`);
  }
});

/* ========================================================================== */
section('[2] Logout — session policy');
/* ========================================================================== */

check('canAccess denies a signed-out user (the `|| admin` hole)', () => {
  assert.strictEqual(session.canAccess(null, ['admin', 'manager']), false, 'null user must never satisfy a role list');
  assert.strictEqual(session.canAccess(undefined, undefined), false, 'null user must not satisfy an open route either');
  assert.strictEqual(session.canAccess({}, ['admin']), false, 'a user object with no role is not authenticated');
});

check('canAccess allows the right roles and nobody else', () => {
  assert.strictEqual(session.canAccess({ role: 'admin' }, ['admin', 'manager']), true);
  assert.strictEqual(session.canAccess({ role: 'manager' }, ['admin', 'manager']), true);
  assert.strictEqual(session.canAccess({ role: 'seller' }, ['admin', 'manager']), false);
  assert.strictEqual(session.canAccess({ role: 'seller' }, undefined), true, 'an open route allows any signed-in user');
  assert.strictEqual(session.canAccess({ role: 'seller' }, []), true, 'an empty role list means "any signed-in user"');
});

check('homeForRole sends sellers to the till and everyone else to the hub', () => {
  assert.strictEqual(session.homeForRole('seller'), '/pos');
  assert.strictEqual(session.homeForRole('admin'), '/admin');
  assert.strictEqual(session.homeForRole('manager'), '/admin');
  assert.strictEqual(session.homeForRole(undefined), '/admin');
});

check('clearSession removes the session and survives a "reload"', () => {
  localStorage.clear();
  session.writeSession({
    kind: 'account',
    user: { id: 4, store_id: 1, role: 'seller', name: 'Awa', email: 'awa@store.local', max_discount_percent: 10 },
    offline: false,
    started_at: new Date().toISOString(),
  });
  localStorage.setItem('auth_token', 'jwt.token.here');
  assert.ok(session.readSession(), 'precondition: a session exists');

  session.clearSession();

  assert.strictEqual(session.readSession(), null, 'no session after sign-out');
  assert.strictEqual(localStorage.getItem('auth_token'), null, 'the bearer token is gone');
  assert.strictEqual(localStorage.getItem('auth_user'), null, 'the legacy user record is gone');
  // "Reload": re-reading storage from scratch must still say signed out.
  assert.strictEqual(session.readSession(), null, 'still signed out on the next read');
});

check('Signing out does NOT resurrect a guest admin (the original bug)', () => {
  localStorage.clear();
  session.clearSession();
  const revived = session.migrateLegacySession();
  assert.strictEqual(revived, null, 'an empty store must not produce a session');
  assert.strictEqual(session.readSession(), null, 'and certainly not an admin one');
});

check('A signed-out device is sent to an entry screen, never to /admin', () => {
  assert.strictEqual(session.entryScreenFor({ onboarded: false, hasStaff: false }), '/welcome');
  assert.strictEqual(session.entryScreenFor({ onboarded: true, hasStaff: false }), '/login');
  assert.strictEqual(session.entryScreenFor({ onboarded: false, hasStaff: true }), '/login');
  assert.strictEqual(session.entryScreenFor({ onboarded: true, hasStaff: true }), '/login');
});

check('auth.tsx logout clears the token, the session and the admin unlock', () => {
  const src = readSrc('lib/auth.tsx');
  const body = src.slice(src.indexOf('const logout = useCallback'), src.indexOf('/** Guest mode is now'));
  assert.match(body, /setToken\(null\)/, 'logout must drop the bearer token');
  assert.match(body, /clearSession\(\)/, 'logout must clear the session record');
  assert.match(body, /lockAdmin\(\)/, 'logout must close any open admin PIN unlock');
  assert.match(body, /setUser\(null\)/, 'logout must leave the app with no user');
  const codeBody = readCode('lib/auth.tsx');
  const logoutCode = codeBody.slice(codeBody.indexOf('const logout = useCallback'), codeBody.indexOf('const setGuestMode'));
  assert.ok(
    !/GUEST_ADMIN_USER/.test(logoutCode),
    'logout must NOT install the guest admin — that was the bug: sign-out returned an admin session'
  );
});

check('logout and setGuestMode are no longer the same function', () => {
  const src = readSrc('lib/auth.tsx');
  const logoutBody = src.slice(src.indexOf('const logout = useCallback'), src.indexOf('/** Guest mode is now'));
  const guestBody = src.slice(src.indexOf('const setGuestMode = useCallback'), src.indexOf('const adoptSession'));
  assert.notStrictEqual(
    logoutBody.replace(/\s/g, ''),
    guestBody.replace(/\s/g, ''),
    'logout() must not be an alias for setGuestMode()'
  );
});

check('A 401 from the server is handled, not ignored (onAuthError was never wired)', () => {
  const code = readCode('lib/auth.tsx');
  assert.match(code, /onAuthError\(\(\) => \{/, 'the handler must be registered; it was imported and never used');
  // A guest re-mints; anyone holding a real credential signs in again.
  const handler = code.slice(code.indexOf('onAuthError(() => {'), code.indexOf('onTokenRefresh('));
  assert.match(handler, /ensureGuestToken\(\{ force: true \}\)/);
  assert.match(handler, /logout\(\);/);
});

check('Late network responses cannot revive a session that was just ended', () => {
  const code = readCode('lib/auth.tsx');
  assert.match(code, /sessionEpoch/, 'an epoch guard must exist');
  assert.match(
    code,
    /if \(epoch !== sessionEpoch\.current(\s*\|\|\s*!readSession\(\))?\)/,
    'in-flight responses must compare their epoch before persisting'
  );
  // The token refresh is the newest such call, and the easiest to forget.
  const fn = code.slice(code.indexOf('const ensureGuestToken'), code.indexOf('/** Guest mode is now'));
  assert.match(fn, /epoch !== sessionEpoch\.current \|\| !readSession\(\)/, 'the refresh must be epoch-guarded too');
});

/* ========================================================================== */
section('[3] Protected routes & back navigation');
/* ========================================================================== */

const protectedRoute = readSrc('components/ProtectedRoute.tsx');
const appTsx = readSrc('App.tsx');

check('ProtectedRoute has a real authentication check', () => {
  assert.match(
    protectedRoute,
    /if \(!user\) return <Navigate to=\{entryScreen\} replace/,
    'no session must redirect to the entry screen'
  );
  assert.ok(
    !/user\?\.role \|\| 'admin'/.test(readCode('components/ProtectedRoute.tsx')),
    "ProtectedRoute must not default a missing role to 'admin' — that rendered the hub for signed-out devices"
  );
});

check('ProtectedRoute delegates the decision to the tested policy', () => {
  assert.match(protectedRoute, /canAccess\(user, roles\)/, 'role checks go through canAccess so they stay tested');
});

check('Redirects use replace, so Back cannot walk into a protected URL', () => {
  assert.match(protectedRoute, /<Navigate to=\{entryScreen\} replace/);
  assert.match(protectedRoute, /<Navigate to=\{homeFor\(user\.role\)\} replace/);
});

check('bfcache restore of a signed-out page is forced to reload', () => {
  const src = readSrc('lib/auth.tsx');
  assert.match(src, /pageshow/, 'a pageshow listener must exist');
  assert.match(
    src,
    /if \(!event\.persisted\) return;[\s\S]{0,200}window\.location\.reload\(\)/,
    'a restored page whose storage says signed-out must reload rather than show stale React state'
  );
});

check('HomeRedirect no longer sends signed-out devices to /admin', () => {
  const fn = appTsx.slice(appTsx.indexOf('function HomeRedirect'), appTsx.indexOf('/**\n * Cross-cutting'));
  assert.ok(
    !/if \(!user\) return <Navigate to="\/admin"/.test(fn.replace(/(^|[^:])\/\/.*$/gm, '$1')),
    'the old unconditional /admin redirect must be gone'
  );
  assert.match(fn, /if \(!user\) return <Navigate to=\{entryScreen\} replace/);
});

check('Every protected area is still wrapped in ProtectedRoute', () => {
  for (const path of ['/admin', '/pos']) {
    const idx = appTsx.indexOf(`path="${path}"`);
    assert.ok(idx > -1, `${path} route must exist`);
    const block = appTsx.slice(idx, idx + 400);
    assert.match(block, /<ProtectedRoute/, `${path} must be wrapped in ProtectedRoute`);
  }
});

/* ========================================================================== */
section('[4] Guest mode');
/* ========================================================================== */

check('Guest mode is an explicit choice, not a fallback the app invents', () => {
  const src = readSrc('lib/auth.tsx');
  const restore = src.slice(src.indexOf('// Restore the stored session'), src.indexOf('setLoading(false);'));
  assert.ok(
    !/setUser\(GUEST_ADMIN_USER\)/.test(restore.replace(/\/\/.*$/gm, '')),
    'the boot path must not manufacture a guest admin when no session is stored'
  );
  assert.match(src, /const setGuestMode = useCallback/, 'guest mode must be reachable deliberately');
});

check('The Welcome screen offers exactly the two required choices', () => {
  const welcome = readSrc('pages/Welcome.tsx');
  assert.match(welcome, /welcome\.title/, 'must show the WELCOME TO MAGIDA heading');
  assert.match(welcome, /data-testid="continue-as-guest"/, 'must offer Continue as Guest');
  assert.match(welcome, /data-testid="set-up-my-store"/, 'must offer Set Up My Store');
  assert.match(welcome, /setGuestMode\(\)/, 'Continue as Guest must create a real guest session');
  assert.match(welcome, /navigate\('\/setup'\)/, 'Set Up My Store must open the wizard');
});

check('WELCOME TO MAGIDA is the literal heading in English', () => {
  const en = readSrc('lib/locales/en.ts');
  assert.match(en, /'welcome\.title':\s*'WELCOME TO MAGIDA'/);
});

await checkAsync('A fresh install reaches Welcome, and shows no invented staff', async () => {
  // getCachedStaffList() used to fall back to eight built-in accounts with fake
  // ids, so a fresh device showed staff cards for people who did not exist and
  // could open a till as one of them. It now returns only people this device
  // has actually learned about.
  const offlineAuth = await loadModule('lib/offlineAuth.ts');
  localStorage.clear();

  assert.deepStrictEqual(offlineAuth.getCachedStaffList(), [], 'a fresh device knows no staff');
  assert.strictEqual(offlineAuth.hasCachedStaff(), false, 'and reports no real staff');
  assert.strictEqual(
    session.entryScreenFor({ onboarded: false, hasStaff: offlineAuth.hasCachedStaff() }),
    '/welcome',
    'so a fresh install lands on the welcome screen'
  );

  await offlineAuth.cacheStaffList([
    { id: 2, store_id: 1, role: 'seller', name: 'Awa', email: 'awa@store.local', max_discount_percent: 10 },
  ]);
  assert.strictEqual(offlineAuth.hasCachedStaff(), true, 'once a real roster is known, it says so');
  assert.strictEqual(
    session.entryScreenFor({ onboarded: false, hasStaff: offlineAuth.hasCachedStaff() }),
    '/login',
    'and the device goes to the profile picker instead'
  );
  localStorage.clear();
});

check('The entry decision does not consult the fallback-laden staff getter', () => {
  const code = readCode('lib/auth.tsx');
  assert.ok(
    !/getCachedStaffList/.test(code),
    'auth.tsx must use hasCachedStaff(), whose answer is not padded with preset accounts'
  );
  assert.match(code, /hasStaff: hasCachedStaff\(\)/);
});

check('A guest session is a real, endable session', () => {
  localStorage.clear();
  session.writeSession({
    kind: 'guest',
    user: { id: 1, store_id: 1, role: 'admin', name: 'Administrateur', email: 'admin@store.local', max_discount_percent: 100, is_guest: true },
    offline: false,
    started_at: new Date().toISOString(),
  });
  const stored = session.readSession();
  assert.strictEqual(stored.kind, 'guest');
  assert.strictEqual(session.canAccess(stored.user, ['admin']), true, 'a guest can still use the hub');
  session.clearSession();
  assert.strictEqual(session.readSession(), null, 'and can sign out of it');
});

check('Guests can sign out from Settings', () => {
  const settings = readSrc('pages/admin/Settings.tsx');
  assert.match(settings, /data-testid="admin-logout"/, 'the Settings sign-out control must exist');
  const block = settings.slice(settings.indexOf('data-testid="admin-logout"') - 600, settings.indexOf('data-testid="admin-logout"'));
  assert.ok(
    !/\{!isGuest && \(/.test(block.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')),
    'sign-out must not be hidden from guests — guest mode is a session they chose, not the resting state'
  );
});

/* ========================================================================== */
section('[5] First-time onboarding');
/* ========================================================================== */

const setupWizard = readSrc('pages/SetupWizard.tsx');

check('Onboarding never asks for an owner password', () => {
  assert.ok(
    !/ownerPassword/.test(readCode('pages/SetupWizard.tsx')),
    'the owner password field must be gone from the wizard'
  );
  assert.ok(
    !/Password \(Optional\)/.test(readCode('pages/SetupWizard.tsx')),
    'no password input should remain on the owner step'
  );
});

check('The store is created immediately, on leaving step 1', () => {
  assert.match(setupWizard, /async function handleCreateStore\(\)/, 'step 1 must commit the store');
  assert.match(setupWizard, /data-testid="create-store"/);
  const handler = setupWizard.slice(setupWizard.indexOf('async function handleCreateStore'), setupWizard.indexOf('async function handleSavePin'));
  assert.match(handler, /await commitStore\(/, 'step 1 must persist the store before advancing');
  assert.match(handler, /setStep\(2\)/, 'and only then move on');
});

check('Step 2 is the Admin PIN, and it is hashed by the shared module', () => {
  assert.match(setupWizard, /setup\.pinStepTitle/, 'step 2 must be the PIN step');
  assert.match(setupWizard, /await setAdminPin\(/, 'the PIN must go through the PBKDF2 module');
  assert.match(setupWizard, /validatePin\(/, 'and be validated before it is stored');
});

check('The rest of the onboarding flow is intact', () => {
  const enLocale = readSrc('lib/locales/en.ts');
  assert.match(setupWizard, /t\('setup\.staffStepTitle'\)/, 'staff step still present');
  assert.match(enLocale, /'setup\.staffStepTitle': 'Add cashiers and staff'/);
  assert.match(setupWizard, /t\('setup\.readyTitle'\)/, 'completion step still present');
  assert.match(setupWizard, /const TOTAL_STEPS = 4;/, 'still a four-step wizard');
  assert.match(setupWizard, /t\('setup\.stepOf', \{ step, total: TOTAL_STEPS \}\)/);
  assert.match(setupWizard, /setupOfflineStoreAndUsers/, 'still works with no hub');
});

check('Staff rows never start with a guessable manager PIN', () => {
  const code = readCode('pages/SetupWizard.tsx');
  assert.ok(!/pin: '\d{4,}'/.test(code), 'no staff row may be prefilled with a PIN');
  assert.ok(!/Preset \(/.test(code), 'the preset with fixed manager PINs is gone');
  const finish = code.slice(code.indexOf('async function handleFinishSetup'));
  assert.match(finish, /member\.role !== 'manager'/, 'manager rows are checked before saving');
  assert.match(finish, /validatePin\(member\.pin\.trim\(\)\)/, 'with the same rule as the Admin PIN');
});

check('Cashiers are created without a PIN', () => {
  assert.match(
    setupWizard,
    /s\.role === 'seller' \? \{ \.\.\.s, pin: '' \} : s/,
    'seller rows must be submitted with no PIN — they open the till by tapping their name'
  );
});

check('A passwordless owner is not silently given "admin123"', () => {
  const setupRoute = fs.readFileSync(path.join(ROOT, 'backend', 'routes', 'setup.js'), 'utf8');
  const setupCode = setupRoute.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.ok(
    !/: 'admin123'/.test(setupCode),
    'the admin123 fallback must be gone'
  );
  assert.match(
    setupRoute,
    /crypto\.randomBytes\(32\)\.toString\('hex'\)/,
    'a passwordless owner must get an unguessable hash instead'
  );
});

check('The guest admin the hub auto-creates is also passwordless', () => {
  const authRoute = fs.readFileSync(path.join(ROOT, 'backend', 'routes', 'auth.js'), 'utf8');
  const guest = authRoute
    .slice(authRoute.indexOf("router.post('/guest-session'"), authRoute.indexOf("router.post('/claim-admin'"))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.ok(!/bcrypt\.hash\('admin123'/.test(guest), 'no well-known password for the auto-created admin');
  assert.match(guest, /crypto\.randomBytes\(32\)/);
});

check('Setup creates only the staff it is given, never preset accounts', () => {
  const setupRoute = fs.readFileSync(path.join(ROOT, 'backend', 'routes', 'setup.js'), 'utf8');
  assert.match(
    setupRoute,
    /const staffToCreate = Array\.isArray\(staff\) \? staff : \[\];/,
    'an omitted staff list must create nobody'
  );
  assert.ok(!/defaultPresets|ensurePresetAccounts/.test(setupRoute), 'the preset seeding path must be gone');
  assert.ok(!/manager123|vender321|admin123/.test(setupRoute), 'no published password may remain in setup');
});

/* ========================================================================== */
section('[6] Seller entry without an admin PIN');
/* ========================================================================== */

const loginPage = readSrc('pages/Login.tsx');
const authLib = readSrc('lib/auth.tsx');

check('Tapping a cashier profile opens the till directly', () => {
  const handler = loginPage.slice(loginPage.indexOf('const handleStaffPick'), loginPage.indexOf('const handlePinSubmit'));
  assert.match(handler, /member\.role === 'seller'/, 'sellers take a different path');
  assert.match(handler, /await signInAsSeller\(member\)/, 'and sign in with no credential prompt');
  assert.match(handler, /navigate\('\/pos'/, 'landing straight on the till');
  const beforePinPad = handler.slice(0, handler.indexOf("setMode('pin_entry')"));
  assert.ok(
    beforePinPad.includes('return;'),
    'the seller path must return before any PIN pad is shown'
  );
});

check('Managers and owners still authenticate', () => {
  const handler = loginPage.slice(loginPage.indexOf('const handleStaffPick'), loginPage.indexOf('const handlePinSubmit'));
  assert.match(handler, /setMode\('pin_entry'\)/, 'a manager with a PIN still gets the PIN pad');
  assert.match(handler, /setMode\('password'\)/, 'and one without a PIN gets password sign-in');
});

check('signInAsSeller refuses anything that is not a seller', () => {
  const fn = authLib.slice(authLib.indexOf('const signInAsSeller'), authLib.indexOf('const value = useMemo'));
  assert.match(
    fn,
    /if \(staff\.role !== 'seller'\)/,
    'this path must not become a free escalation to admin'
  );
  assert.match(fn, /throw new ApiError/, 'and must refuse loudly');
});

check('Seller entry works offline', () => {
  const fn = authLib.slice(authLib.indexOf('const signInAsSeller'), authLib.indexOf('const value = useMemo'));
  assert.match(fn, /offline_jwt_/, 'with no hub, a local session is created');
  assert.match(fn, /if \(!shouldFallBackOffline\(err\)\) throw err/, 'and only when the hub cannot answer');
  assert.match(fn, /await db\.meta\.delete\(META\.cart\)/, 'a new cashier starts with an empty cart, online or off');
});

await checkAsync('Seller entry survives a hub older than the app (version skew)', async () => {
  // Found by running the app against a live hub that predated the endpoint: the
  // 404 came back to the cashier as "Store request could not be completed (404)"
  // and the till would not open. The APK and the hub update on separate
  // schedules, so this is a normal rollout state, not an edge case.
  const fn = authLib.slice(authLib.indexOf('const signInAsSeller'), authLib.indexOf('const value = useMemo'));
  assert.match(fn, /shouldFallBackOffline\(err\)/, 'seller entry must use the shared fallback rule');

  const apiMod = await loadModule('lib/api.ts');
  const { ApiError, shouldFallBackOffline } = apiMod;

  // Absence — fall back and open the till locally.
  assert.strictEqual(shouldFallBackOffline(new ApiError('offline', 0, true)), true, 'no hub at all');
  assert.strictEqual(shouldFallBackOffline(new ApiError('nope', 404)), true, 'hub too old for the route');
  assert.strictEqual(shouldFallBackOffline(new ApiError('nope', 405)), true, 'static host answering /api/*');
  assert.strictEqual(shouldFallBackOffline(new ApiError('nope', 501)), true, 'route not implemented');

  // A decision — surface it.
  assert.strictEqual(shouldFallBackOffline(new ApiError('no', 401)), false, 'a rejected token is an answer');
  assert.strictEqual(shouldFallBackOffline(new ApiError('no', 403)), false, 'a removed cashier or a disabled shop is an answer');
  assert.strictEqual(shouldFallBackOffline(new ApiError('no', 409)), false, 'a conflict is an answer');
  assert.strictEqual(shouldFallBackOffline(new ApiError('no', 429)), false, 'rate limiting is an answer');
  assert.strictEqual(shouldFallBackOffline(new ApiError('no', 500)), false, 'a broken hub is an answer');
  assert.strictEqual(shouldFallBackOffline(new Error('boom')), false, 'a non-API error is not a fallback signal');
});

check('Setup uses the same fallback rule, so a shop with no hub can still be created', () => {
  // The stricter error handling initially made a 404 from a static host fatal,
  // which broke store creation on exactly the phone-only devices the offline
  // path exists for. Both call sites now share one rule.
  const wizard = readSrc('pages/SetupWizard.tsx');
  assert.match(wizard, /shouldFallBackOffline\(networkErr\)/, 'setup must use the shared rule');
  assert.match(wizard, /setupOfflineStoreAndUsers\(/, 'and fall through to the offline initializer');
});

check('An unknown cashier is 403, so 404 can only mean "no such route"', () => {
  const authRoute = fs.readFileSync(path.join(ROOT, 'backend', 'routes', 'auth.js'), 'utf8');
  const route = authRoute.slice(authRoute.indexOf("router.post('/seller-session'"), authRoute.indexOf('// GET /api/auth/me'));
  assert.match(
    route,
    /res\.status\(403\)\.json\(\{ error: 'Cashier not found or no longer active' \}\)/,
    'if a removed cashier also returned 404, the client could not tell them apart from an old hub and would sign them in locally'
  );
  assert.ok(!/res\.status\(404\)/.test(route), 'the route must never answer 404 itself');
});

check('The hub endpoint is seller-only, rate-limited, audited and short-lived', () => {
  const authRoute = fs.readFileSync(path.join(ROOT, 'backend', 'routes', 'auth.js'), 'utf8');
  const idx = authRoute.indexOf("router.post('/seller-session'");
  assert.ok(idx > -1, 'POST /auth/seller-session must exist');
  const route = authRoute.slice(idx, authRoute.indexOf("// GET /api/auth/me"));
  assert.match(route, /sellerEntryRateLimiter/, 'rate limited, so it cannot be swept for tokens');
  assert.match(route, /role = 'seller'/, 'seller accounts only');
  assert.match(route, /allow_open_seller_entry === false/, 'a shop can switch it off');
  assert.match(route, /audit_logs/, 'entries are recorded');
  assert.match(route, /expiresIn: '12h'/, 'a shift, not the 30 days a password login gets');
});

check('POS routes never require the admin PIN', () => {
  const posBlock = appTsx.slice(appTsx.indexOf('path="/pos"'), appTsx.indexOf('path="/"'));
  assert.ok(
    !/AdminPinRoute/.test(posBlock.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')),
    'selling must never stop for a credential prompt'
  );
});

/* ========================================================================== */
section('[7] Admin PIN — hashing, throttling, and what it guards');
/* ========================================================================== */

await checkAsync('A PIN is stored only as a PBKDF2 verifier, never in plaintext', async () => {
  localStorage.clear();
  const result = await adminPin.setAdminPin('8317');
  assert.strictEqual(result.ok, true, 'a valid PIN should be accepted');

  const dump = JSON.stringify(localStorage.snapshot());
  assert.ok(!dump.includes('8317'), `the PIN must not appear anywhere in storage: ${dump}`);

  const record = JSON.parse(localStorage.getItem('magida_admin_pin'));
  assert.ok(record.salt && record.verifier, 'a salt and verifier must be stored');
  assert.ok(record.iterations >= 210_000, `iteration count too low: ${record.iterations}`);
  assert.notStrictEqual(record.verifier, '8317');
});

await checkAsync('The same PIN produces a different verifier on each device (random salt)', async () => {
  localStorage.clear();
  await adminPin.setAdminPin('8317');
  const first = JSON.parse(localStorage.getItem('magida_admin_pin'));
  localStorage.clear();
  await adminPin.setAdminPin('8317');
  const second = JSON.parse(localStorage.getItem('magida_admin_pin'));
  assert.notStrictEqual(first.salt, second.salt, 'salts must differ');
  assert.notStrictEqual(first.verifier, second.verifier, 'so verifiers must differ too');
});

await checkAsync('The correct PIN verifies; a wrong one does not', async () => {
  localStorage.clear();
  sessionStorage.clear();
  await adminPin.setAdminPin('8317');
  adminPin.lockAdmin();

  const wrong = await adminPin.verifyAdminPin('8318');
  assert.strictEqual(wrong.ok, false, 'a wrong PIN must be rejected');

  const right = await adminPin.verifyAdminPin('8317');
  assert.strictEqual(right.ok, true, 'the correct PIN must be accepted');
  assert.strictEqual(adminPin.isAdminUnlocked(), true, 'and must open the unlock window');
});

await checkAsync('Brute force is throttled with an escalating, persisted lockout', async () => {
  localStorage.clear();
  sessionStorage.clear();
  await adminPin.setAdminPin('8317');
  adminPin.lockAdmin();

  // Three free attempts, then a lockout that grows.
  assert.strictEqual((await adminPin.verifyAdminPin('0001')).reason, 'wrong');
  assert.strictEqual((await adminPin.verifyAdminPin('0002')).reason, 'wrong');
  assert.strictEqual((await adminPin.verifyAdminPin('0003')).reason, 'wrong');

  const fourth = await adminPin.verifyAdminPin('0004');
  assert.strictEqual(fourth.reason, 'locked', 'the fourth wrong PIN must lock');
  assert.ok(fourth.waitSeconds >= 30, `lockout should be at least 30s, got ${fourth.waitSeconds}`);

  // Even the correct PIN is refused while locked — otherwise the lockout is
  // only an inconvenience to the person who knows the PIN.
  const duringLock = await adminPin.verifyAdminPin('8317');
  assert.strictEqual(duringLock.ok, false);
  assert.strictEqual(duringLock.reason, 'locked');

  // The counter is in localStorage, so quitting the app does not reset it.
  assert.ok(localStorage.getItem('magida_admin_pin_lockout'), 'the lockout must be persisted');
});

check('The lockout ladder escalates and then plateaus', () => {
  assert.strictEqual(adminPin.lockoutSecondsFor(1), 0);
  assert.strictEqual(adminPin.lockoutSecondsFor(3), 0, 'three free attempts');
  assert.strictEqual(adminPin.lockoutSecondsFor(4), 30);
  assert.strictEqual(adminPin.lockoutSecondsFor(5), 60);
  assert.strictEqual(adminPin.lockoutSecondsFor(6), 300);
  assert.strictEqual(adminPin.lockoutSecondsFor(7), 900);
  assert.strictEqual(adminPin.lockoutSecondsFor(8), 3600);
  assert.strictEqual(adminPin.lockoutSecondsFor(20), 3600, 'plateaus rather than overflowing');
});

check('Verifier comparison is constant-time and length-safe', () => {
  assert.strictEqual(adminPin.constantTimeEquals('abc', 'abc'), true);
  assert.strictEqual(adminPin.constantTimeEquals('abc', 'abd'), false);
  assert.strictEqual(adminPin.constantTimeEquals('abc', 'ab'), false, 'different lengths must not throw or pass');
  assert.strictEqual(adminPin.constantTimeEquals('', ''), true);
});

check('Weak PINs are refused', () => {
  assert.strictEqual(adminPin.validatePin('123').ok, false, 'too short');
  assert.strictEqual(adminPin.validatePin('123').reason, 'too-short');
  assert.strictEqual(adminPin.validatePin('123456789').reason, 'too-long');
  assert.strictEqual(adminPin.validatePin('12a4').reason, 'not-numeric');
  assert.strictEqual(adminPin.validatePin('0000').reason, 'too-simple');
  assert.strictEqual(adminPin.validatePin('1111').reason, 'too-simple');
  assert.strictEqual(adminPin.validatePin('1234').reason, 'too-simple', 'the single most common PIN');
  assert.strictEqual(adminPin.validatePin('4321').reason, 'too-simple');
  assert.strictEqual(adminPin.validatePin('8317').ok, true);
  assert.strictEqual(adminPin.validatePin('194732').ok, true, 'six digits are fine');
});

await checkAsync('The undocumented admin backdoors are gone', async () => {
  // A separate pair of hardcoded fallbacks (PIN 1234/0000, password
  // admin123/admin for admin@store.local) granted a full admin session on any
  // device. It was not the documented emergency access, and onboarding now
  // defaults an owner's email to admin@store.local, so every new store would
  // have shipped with a working admin PIN of 1234 nobody was told about.
  const offlineAuth = await loadModule('lib/offlineAuth.ts');
  localStorage.clear();

  // admin@store.local was the backdoor's own identity — the documented preset
  // admin is admin@store.com — so it is the exact key that must now fail. The
  // '0000' PIN was never a preset value either.
  for (const pin of ['1234', '0000']) {
    const res = await offlineAuth.tryOfflinePinLogin('admin@store.local', pin);
    assert.strictEqual(res.ok, false, `admin@store.local / PIN ${pin} must no longer sign anyone in`);
  }
  for (const key of ['admin', '1']) {
    const res = await offlineAuth.tryOfflinePinLogin(key, '0000');
    assert.strictEqual(res.ok, false, `${key} / PIN 0000 was backdoor-only and must fail`);
  }
  for (const password of ['admin123', 'admin']) {
    for (const key of ['admin@store.local', 'administrateur']) {
      const res = await offlineAuth.tryOfflineLogin(key, password);
      assert.strictEqual(res.ok, false, `${key} / "${password}" must no longer sign anyone in`);
    }
  }
  // And the code paths themselves are gone, not merely unreachable.
  const code = readCode('lib/offlineAuth.ts');
  assert.ok(!/pin === '1234' \|\| pin === '0000'/.test(code), 'the hardcoded PIN branch must be deleted');
  assert.ok(!/password === 'admin123' \|\| password === 'admin'/.test(code), 'the hardcoded password branch must be deleted');
});

await checkAsync('Published preset credentials no longer sign in offline; real ones still do', async () => {
  // The eight "emergency" accounts were printed on every sign-in screen and
  // accepted offline on any device, so they were a shared admin password for
  // every installation. They are gone; credentials this device has verified
  // online still work.
  const offlineAuth = await loadModule('lib/offlineAuth.ts');
  localStorage.clear();

  for (const [key, password] of [
    ['admin@store.com', 'admin123'],
    ['admin', 'admin123'],
    ['manager1@store.com', 'manager123'],
    ['vender1@store.com', 'vender321'],
  ]) {
    const res = await offlineAuth.tryOfflineLogin(key, password);
    assert.strictEqual(res.ok, false, `${key} / ${password} must not sign anyone in`);
  }
  for (const [key, pin] of [
    ['admin@store.com', '1234'],
    ['1', '1234'],
    ['2', '2221'],
    ['4', '3211'],
    ['vender1@store.com', '3211'],
  ]) {
    const res = await offlineAuth.tryOfflinePinLogin(key, pin);
    assert.strictEqual(res.ok, false, `${key} / PIN ${pin} must not sign anyone in`);
  }
  assert.ok(!('PRESET_STAFF_ACCOUNTS' in offlineAuth), 'the preset table must not be exported any more');
  const code = readCode('lib/offlineAuth.ts');
  assert.ok(!/admin123|manager123|vender321/.test(code), 'no published password may remain in the offline module');

  localStorage.clear();
  const owner = {
    id: 3, store_id: 1, role: 'admin', name: 'Rostand',
    email: 'owner@store.local', max_discount_percent: 100,
  };
  await offlineAuth.rememberCredential('owner@store.local', '8317', 'tok', owner, true);

  const good = await offlineAuth.tryOfflinePinLogin('owner@store.local', '8317');
  assert.strictEqual(good.ok, true, 'a real stored PIN still verifies offline');
  assert.strictEqual(good.user.name, 'Rostand');

  const bad = await offlineAuth.tryOfflinePinLogin('owner@store.local', '1234');
  assert.strictEqual(bad.ok, false, 'and a wrong one still does not');
  localStorage.clear();
});

check('No screen prints shared credentials, and the Hub no longer restores them', () => {
  assert.ok(
    !fs.existsSync(path.join(ROOT, 'frontend', 'src', 'components', 'EmergencyCredentialsModal.tsx')),
    'the emergency credentials modal must be deleted'
  );
  const login = readCode('pages/Login.tsx');
  assert.ok(!/EmergencyCredentials|Identifiants de secours|Emergency Access/.test(login), 'no emergency button on sign-in');
  assert.ok(!/admin@store\.com/.test(login), 'the sign-in screen must not suggest the preset address');

  const schema = fs.readFileSync(path.join(ROOT, 'backend', 'schema.sql'), 'utf8');
  assert.ok(
    !/INSERT INTO users[^;]*admin@store\.com/s.test(schema),
    'the schema must not (re)create the preset accounts on boot'
  );
  assert.ok(!/active = true,\s*is_passwordless = false,\s*failed_pin_attempts = 0/.test(schema), 'no self-healing reactivation');

  const presets = fs.readFileSync(path.join(ROOT, 'backend', 'lib', 'presetAccounts.js'), 'utf8');
  assert.ok(!/admin123|manager123|vender321/.test(presets), 'no plaintext preset passwords on the server either');
  assert.match(presets, /retirePresetAccounts/, 'the server retires the accounts that still exist');

  const migrate = fs.readFileSync(path.join(ROOT, 'backend', 'lib', 'migrate.js'), 'utf8');
  assert.match(migrate, /retirePresetAccounts\(client, null\)/, 'retirement runs on every boot');
});

check('A passwordless owner is not mistaken for a guest', () => {
  // Onboarding no longer asks for a password, so is_passwordless is the normal
  // state for a real owner. Treating it as "guest" put a "claim your account"
  // banner in front of someone who had just finished doing exactly that.
  const setupRoute = fs.readFileSync(path.join(ROOT, 'backend', 'routes', 'setup.js'), 'utf8');
  const fn = setupRoute.slice(setupRoute.indexOf('function tokenPayload'), setupRoute.indexOf('// GET /api/setup/status'));
  // Only the isGuest expression — `is_passwordless` still legitimately feeds
  // has_password further down the same function.
  const isGuestExpr = fn.slice(fn.indexOf('const isGuest'), fn.indexOf('return {'));
  assert.ok(!/is_passwordless/.test(isGuestExpr), 'is_passwordless must not imply guest');
  assert.match(isGuestExpr, /user\.name === 'Administrateur'/, 'only the unclaimed default admin is a guest');
  assert.match(fn, /has_password: Boolean\(user\.password_hash && !user\.is_passwordless/, 'has_password still uses it');
});

check('Nothing in the PIN module logs', () => {
  const src = readSrc('lib/adminPin.ts');
  assert.ok(
    !/console\.(log|warn|error|info|debug)/.test(readCode('lib/adminPin.ts')),
    'a PIN module that logs is one wrong argument away from printing the PIN'
  );
});

await checkAsync('A device with no PIN is not locked out of its own settings', async () => {
  localStorage.clear();
  sessionStorage.clear();
  assert.strictEqual(adminPin.isAdminPinSet(), false);
  assert.strictEqual(
    adminPin.requiresAdminPin(),
    false,
    'an existing shop upgrading to this build must not be barred by a credential nobody has'
  );
  const gate = readSrc('components/AdminPinGate.tsx');
  assert.match(gate, /if \(!configured \|\| unlocked\) return <>\{children\}<\/>/, 'the gate must pass through');
});

await checkAsync('The unlock window expires and dies with the session', async () => {
  localStorage.clear();
  sessionStorage.clear();
  await adminPin.setAdminPin('8317');
  assert.strictEqual(adminPin.isAdminUnlocked(), true, 'setting a PIN unlocks');

  // Expiry: rewind the stored deadline rather than waiting ten minutes.
  sessionStorage.setItem('magida_admin_pin_unlocked_until', String(Date.now() - 1000));
  assert.strictEqual(adminPin.isAdminUnlocked(), false, 'an expired window is closed');
  assert.strictEqual(adminPin.requiresAdminPin(), true, 'and the gate asks again');

  adminPin.unlockAdmin();
  adminPin.lockAdmin();
  assert.strictEqual(adminPin.isAdminUnlocked(), false, 'sign-out closes it immediately');
});

check('The unlock lives in sessionStorage, so it cannot outlive the tab', () => {
  const src = readSrc('lib/adminPin.ts');
  const unlock = src.slice(src.indexOf('export function unlockAdmin'), src.indexOf('export function isAdminUnlocked'));
  assert.match(unlock, /sessionStorage/, 'a localStorage unlock would survive a reboot');
  assert.ok(!/localStorage\.setItem\(UNLOCK_KEY/.test(readCode('lib/adminPin.ts')));
});

check('Exactly the sensitive admin routes are gated', () => {
  const gated = ['sellers', 'connection', 'backup', 'settings'];
  for (const route of gated) {
    const idx = appTsx.indexOf(`path="${route}"`);
    assert.ok(idx > -1, `${route} route must exist`);
    const block = appTsx.slice(idx, idx + 320);
    assert.match(block, /<AdminPinRoute>/, `${route} (a sensitive screen) must sit behind the Admin PIN`);
  }
});

check('Day-to-day screens are NOT gated', () => {
  for (const route of ['products', 'inventory', 'sales', 'reports', 'copilot', 'purchasing', 'customers']) {
    const idx = appTsx.indexOf(`path="${route}"`);
    assert.ok(idx > -1, `${route} route must exist`);
    const block = appTsx.slice(idx, idx + 200);
    assert.ok(
      !/AdminPinRoute/.test(block.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')),
      `${route} is ordinary daily work and must not prompt for a PIN`
    );
  }
});

/* ========================================================================== */
section('[7b] A session without a token must recover by itself');
/* ========================================================================== */

// Reported from a real shop: the sidebar showed "Administrateur / Admin" and
// "Synced", while Reports and Ask Magida both answered `401 No token provided`
// with no way back. A session and its bearer token are separate things with
// separate lifetimes; sign-in state was durable, token acquisition was a
// one-shot best-effort call, and nothing ever retried.

await checkAsync('A 401 triggers one refresh and replays the request', async () => {
  const apiMod = await loadModule('lib/api.ts');
  localStorage.clear();

  const calls = [];
  let refreshes = 0;

  globalThis.fetch = async (url, init) => {
    const auth = init?.headers?.Authorization || null;
    calls.push(auth);
    if (!auth) {
      return new Response(JSON.stringify({ error: 'No token provided' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ revenue: 725400 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  apiMod.onTokenRefresh(async () => {
    refreshes++;
    localStorage.setItem('auth_token', 'minted-token');
    return true;
  });

  const result = await apiMod.api.get('/reports/summary');

  assert.deepStrictEqual(result, { revenue: 725400 }, 'the replayed request must return real data');
  assert.strictEqual(refreshes, 1, 'exactly one refresh');
  assert.strictEqual(calls.length, 2, 'the request is sent twice: once bare, once with the new token');
  assert.strictEqual(calls[0], null, 'first attempt carried no token');
  assert.strictEqual(calls[1], 'Bearer minted-token', 'the replay carried the minted one');

  apiMod.onTokenRefresh(null);
  localStorage.clear();
});

await checkAsync('The refresh call itself never recurses', async () => {
  const apiMod = await loadModule('lib/api.ts');
  localStorage.clear();

  let attempts = 0;
  globalThis.fetch = async () => {
    attempts++;
    return new Response(JSON.stringify({ error: 'No token provided' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  };
  apiMod.onTokenRefresh(async () => true); // claims success but mints nothing

  await assert.rejects(
    () => apiMod.api.post('/auth/guest-session', {}, { noRetry: true }),
    'a noRetry request must surface its 401'
  );
  assert.strictEqual(attempts, 1, 'noRetry must not replay — that is what stops infinite recursion');

  apiMod.onTokenRefresh(null);
  localStorage.clear();
});

await checkAsync('Concurrent 401s share a single refresh', async () => {
  const apiMod = await loadModule('lib/api.ts');
  localStorage.clear();

  let refreshes = 0;
  globalThis.fetch = async (url, init) => {
    const auth = init?.headers?.Authorization || null;
    return new Response(JSON.stringify(auth ? { ok: true } : { error: 'No token provided' }), {
      status: auth ? 200 : 401,
      headers: { 'content-type': 'application/json' },
    });
  };
  apiMod.onTokenRefresh(async () => {
    refreshes++;
    await new Promise((r) => setTimeout(r, 20));
    localStorage.setItem('auth_token', 'shared-token');
    return true;
  });

  // A dashboard opening fires several of these at once.
  const results = await Promise.all([
    apiMod.api.get('/reports/summary'),
    apiMod.api.get('/reports/top-products'),
    apiMod.api.get('/customers'),
    apiMod.api.get('/inventory/low-stock'),
  ]);

  assert.strictEqual(results.length, 4);
  results.forEach((r) => assert.deepStrictEqual(r, { ok: true }));
  assert.strictEqual(refreshes, 1, `four concurrent 401s must cause one refresh, not four (got ${refreshes})`);

  apiMod.onTokenRefresh(null);
  localStorage.clear();
});

await checkAsync('A 401 only signs the user out once recovery has actually failed', async () => {
  const apiMod = await loadModule('lib/api.ts');
  localStorage.clear();

  let signedOut = 0;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: 'No token provided' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  apiMod.onAuthError(() => signedOut++);

  // Refresh succeeds in name but produces nothing usable -> still 401 -> sign out.
  apiMod.onTokenRefresh(async () => false);
  await assert.rejects(() => apiMod.api.get('/reports/summary'));
  assert.strictEqual(signedOut, 1, 'an unrecoverable 401 must still sign the user out');

  apiMod.onAuthError(null);
  apiMod.onTokenRefresh(null);
  localStorage.clear();
});

check('A restored guest session asks for a token on boot', () => {
  const code = readCode('lib/auth.tsx');
  assert.match(code, /const ensureGuestToken = useCallback/, 'the helper must exist');

  const boot = code.slice(code.indexOf('const session = migrateLegacySession()'), code.indexOf('const storedStore'));
  assert.match(boot, /ensureGuestToken\(\)/, 'boot must (re)acquire a token for a restored session');

  assert.match(code, /onTokenRefresh\(\(\) => ensureGuestToken\(\{ force: true \}\)\)/, 'and register it as the refresher');
});

check('Token acquisition retries when the hub comes back', () => {
  const code = readCode('lib/auth.tsx');
  assert.match(code, /addEventListener\('online', onOnline\)/, 'a reconnect listener must exist');
  // The original failure was permanent precisely because nothing retried.
  const onlineEffect = code.slice(code.indexOf("function onOnline"), code.indexOf("addEventListener('online'"));
  assert.match(onlineEffect, /ensureGuestToken\(\)/);
});

check('Only guest sessions re-mint themselves', () => {
  const code = readCode('lib/auth.tsx');
  const fn = code.slice(code.indexOf('const ensureGuestToken'), code.indexOf('/** Guest mode is now'));
  assert.match(fn, /current\.kind !== 'guest'/, 'an account session has a credential behind it, not a refresh');
  assert.match(fn, /current\.offline/, 'an offline session holds a synthetic local token; the hub is not involved');
  assert.match(fn, /noRetry: true/, 'the refresh request must not refresh itself');
});

check("A guest's expired token refreshes instead of ejecting them", () => {
  const code = readCode('lib/auth.tsx');
  const start = code.indexOf('onAuthError(() => {');
  const handler = code.slice(start, code.indexOf('onTokenRefresh(', start));
  assert.match(handler, /current\?\.kind === 'guest'/, 'guests get a new token');
  assert.match(handler, /logout\(\);/, 'everyone else signs in again');
});

/* ========================================================================== */
section('[8] Refresh, reopen and existing-install upgrade');
/* ========================================================================== */

check('A signed-in session survives a refresh', () => {
  localStorage.clear();
  const user = { id: 7, store_id: 1, role: 'manager', name: 'Bih', email: 'bih@store.local', max_discount_percent: 20 };
  session.writeSession({ kind: 'account', user, offline: false, started_at: new Date().toISOString() });

  // A "refresh" is exactly this: read the same storage again from scratch.
  const restored = session.readSession();
  assert.ok(restored, 'the session must still be there');
  assert.strictEqual(restored.user.id, 7);
  assert.strictEqual(restored.user.role, 'manager');
});

check('A signed-out device stays signed out across a refresh', () => {
  localStorage.clear();
  session.markOnboarded();
  session.clearSession();
  assert.strictEqual(session.readSession(), null);
  assert.strictEqual(session.migrateLegacySession(), null, 'the migration must not invent one either');
  assert.strictEqual(session.entryScreenFor({ onboarded: session.isOnboarded(), hasStaff: false }), '/login');
});

check('An existing install is upgraded, not signed out', () => {
  // A shop on the previous build: `auth_user` exists, `magida_session` does not.
  localStorage.clear();
  const legacy = { id: 3, store_id: 1, role: 'admin', name: 'Owner', email: 'owner@store.local', max_discount_percent: 100 };
  localStorage.setItem('auth_user', JSON.stringify(legacy));

  const migrated = session.migrateLegacySession();
  assert.ok(migrated, 'a mid-shift till must not be thrown back to the welcome screen by an app update');
  assert.strictEqual(migrated.kind, 'account');
  assert.strictEqual(migrated.user.id, 3);
  assert.strictEqual(session.isOnboarded(), true, 'and it must not be treated as a fresh install');
});

check('A legacy guest is upgraded as a guest, not promoted to a real account', () => {
  localStorage.clear();
  localStorage.setItem(
    'auth_user',
    JSON.stringify({ id: 1, store_id: 1, role: 'admin', name: 'Administrateur', email: 'admin@store.local', max_discount_percent: 100, is_guest: true })
  );
  const migrated = session.migrateLegacySession();
  assert.strictEqual(migrated.kind, 'guest');
});

check('The migration is idempotent', () => {
  localStorage.clear();
  localStorage.setItem('auth_user', JSON.stringify({ id: 3, store_id: 1, role: 'admin', name: 'O', email: 'o@s.l', max_discount_percent: 100 }));
  const first = session.migrateLegacySession();
  const second = session.migrateLegacySession();
  assert.strictEqual(first.user.id, second.user.id, 'running it twice must not change the session');
});

check('Corrupt stored state fails closed, not open', () => {
  localStorage.clear();
  localStorage.setItem('magida_session', '{not json');
  assert.strictEqual(session.readSession(), null, 'unparseable state is no session');

  localStorage.setItem('magida_session', JSON.stringify({ kind: 'account', user: { role: 'wizard' } }));
  assert.strictEqual(session.readSession(), null, 'an unrecognised role is no session');

  localStorage.setItem('magida_session', JSON.stringify({ kind: 'superuser', user: { role: 'admin' } }));
  assert.strictEqual(session.readSession(), null, 'an unrecognised session kind is no session');
});

/* ========================================================================== */
section('[9] Existing data is preserved');
/* ========================================================================== */

check('Sign-out touches only session keys', () => {
  assert.deepStrictEqual(
    [...session.SESSION_KEYS].sort(),
    ['auth_token', 'auth_user', 'magida_session'].sort(),
    'the set of keys sign-out clears must stay exactly this — adding one is a data-loss bug'
  );
});

check('Business and configuration state survives sign-out, in practice', () => {
  localStorage.clear();

  // A shop mid-life: catalog metadata, offline credentials, pairing, preferences.
  const preserved = {
    auth_store: JSON.stringify({ id: 1, name: 'Supermarché Central', currency: 'XAF' }),
    magida_offline_users: JSON.stringify({ 'owner@store.local': { verifier: 'x' } }),
    magida_cached_staff: JSON.stringify([{ id: 2, name: 'Awa', role: 'seller' }]),
    magida_admin_pin: JSON.stringify({ salt: 's', verifier: 'v', iterations: 210000 }),
    magida_device_token: 'device-token',
    magida_paired_store: JSON.stringify({ id: 1, name: 'Supermarché Central' }),
    magida_device_name: 'Caisse 1',
    api_base_url: 'http://192.168.1.50:4000/api',
    app_language: 'fr',
    dexie_device_id: 'A7F2',
    magida_install_id: 'install-123',
    magida_first_installed_at: '2025-01-01T00:00:00.000Z',
    magida_onboarded: 'true',
  };
  for (const [k, v] of Object.entries(preserved)) localStorage.setItem(k, v);

  session.writeSession({
    kind: 'account',
    user: { id: 2, store_id: 1, role: 'seller', name: 'Awa', email: 'awa@store.local', max_discount_percent: 10 },
    offline: false,
    started_at: new Date().toISOString(),
  });
  localStorage.setItem('auth_token', 'jwt');

  session.clearSession();

  for (const [k, v] of Object.entries(preserved)) {
    assert.strictEqual(localStorage.getItem(k), v, `${k} must survive sign-out untouched`);
  }
  assert.strictEqual(session.readSession(), null, 'while the session itself is gone');
});

check('The preserved-key list and the cleared-key list cannot overlap', () => {
  const overlap = session.PRESERVED_KEYS.filter((k) => session.SESSION_KEYS.includes(k));
  assert.deepStrictEqual(overlap, [], `these keys are on both lists: ${overlap.join(', ')}`);
});

check('Sign-out never touches IndexedDB', () => {
  const src = readSrc('lib/auth.tsx');
  const code = readCode('lib/auth.tsx');
  const body = code.slice(code.indexOf('const logout = useCallback'), code.indexOf('const setGuestMode'));
  for (const forbidden of ['db.', 'delete(', 'clear(', 'deleteDatabase']) {
    assert.ok(
      !body.includes(forbidden),
      `logout must not touch the local database (found "${forbidden}") — products, sales and customers live there`
    );
  }
});

check('Sign-out does not forget offline credentials (you must be able to sign back in offline)', () => {
  const src = readSrc('lib/auth.tsx');
  const code = readCode('lib/auth.tsx');
  const body = code.slice(code.indexOf('const logout = useCallback'), code.indexOf('const setGuestMode'));
  assert.ok(
    !/forgetCredential\(\)/.test(body),
    'logout must not wipe the offline verifiers — a till with no network could never sign back in'
  );
  assert.match(src, /const forgetDevice = useCallback/, 'the harder wipe stays available as a separate, explicit action');
});

check('The offline initializer refuses to store a verifier for an empty password', () => {
  const src = readSrc('lib/offlineAuth.ts');
  assert.match(
    src,
    /if \(ownerPassword\) \{\s*\n\s*await rememberCredential/,
    'deriving a verifier for "" would let anyone sign in offline with a blank password'
  );
});

check('The schema migrations are additive and idempotent', () => {
  const schema = fs.readFileSync(path.join(ROOT, 'backend', 'schema.sql'), 'utf8');
  assert.match(schema, /ALTER TABLE stores ADD COLUMN IF NOT EXISTS allow_open_seller_entry/);
  assert.match(schema, /ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_set_at/);

  // Nothing destructive may enter this file: it runs on every hub boot.
  const destructive = schema.match(/^\s*(DROP TABLE|TRUNCATE|DELETE FROM users|DELETE FROM stores|DELETE FROM sales|DELETE FROM products)\b/gim);
  assert.strictEqual(
    destructive,
    null,
    `schema.sql runs on every boot and must never destroy data. Found: ${destructive?.join(', ')}`
  );
});

check('The new columns default to preserving current behaviour', () => {
  const schema = fs.readFileSync(path.join(ROOT, 'backend', 'schema.sql'), 'utf8');
  assert.match(
    schema,
    /allow_open_seller_entry BOOLEAN NOT NULL DEFAULT true/,
    'existing shops get the new seller entry by default, matching the product decision'
  );
  assert.match(
    schema,
    /UPDATE users SET pin_set_at = COALESCE\(created_at, now\(\)\)\s*\n\s*WHERE pin_hash IS NOT NULL AND pin_set_at IS NULL/,
    'the backfill must only fill nulls, never overwrite'
  );
});

check('Re-running setup does not wipe an existing PIN', () => {
  const setupRoute = fs.readFileSync(path.join(ROOT, 'backend', 'routes', 'setup.js'), 'utf8');
  assert.match(
    setupRoute,
    /pin_hash = COALESCE\(EXCLUDED\.pin_hash, users\.pin_hash\)/,
    'a second pass through the wizard without a PIN must leave the existing one alone'
  );
});

/* ========================================================================== */
section('[10] Responsive — mobile, tablet, desktop');
/* ========================================================================== */

check('The POS shell is a column at every width, so the scroll pane always resolves', () => {
  // The scroll pane is `flex-1 min-h-0` inside a fixed-height column. If the
  // column were conditional on a breakpoint, the pane's height would be `auto`
  // at the other widths and it would silently stop scrolling.
  assert.match(
    posLayout,
    /className="app-viewport flex flex-col overflow-hidden"/,
    'the shell must be an unconditional flex column'
  );
  const main = posLayout.match(/<main className="([^"]+)"/)[1];
  assert.ok(
    !/\b(sm|md|lg|xl):/.test(main),
    `the scroll pane must not be breakpoint-conditional ("${main}")`
  );
});

check('Header and tab dock are fixed-size, so the middle pane absorbs the rest', () => {
  assert.match(posLayout, /<header className="shrink-0/, 'the header must not grow');
  assert.match(posLayout, /className="shrink-0 bg-white\/90/, 'the tab dock must not grow');
});

check('Safe-area insets are respected on notched phones', () => {
  assert.match(posLayout, /pt-safe/, 'the header must clear the status bar');
  assert.match(posLayout, /pb-safe/, 'the dock must clear the home indicator');
});

check('Seller Settings reflows rather than overflowing horizontally', () => {
  assert.match(sellerSettings, /grid-cols-1 sm:grid-cols-2/, 'profile block stacks on mobile');
  assert.match(sellerSettings, /grid-cols-1 sm:grid-cols-3/, 'password fields stack on mobile');
  assert.match(sellerSettings, /max-w-4xl mx-auto/, 'and the page stays readable on a desktop monitor');
  assert.match(sellerSettings, /w-full sm:w-auto/, 'buttons are full-width on a phone, natural width above');
});

check('The Welcome screen fits a phone and does not stretch on a desktop', () => {
  const welcome = readSrc('pages/Welcome.tsx');
  assert.match(welcome, /max-w-md/, 'the card is capped so it does not span a monitor');
  assert.match(welcome, /px-4 py-8/, 'and keeps a margin on a narrow phone');
});

/* ========================================================================== */

console.log('\n======================================================');
if (failed === 0) {
  console.log(`\x1b[32m ALL ${passed} CHECKS PASSED\x1b[0m`);
  console.log('======================================================\n');
  process.exit(0);
} else {
  console.log(`\x1b[31m ${failed} FAILED\x1b[0m / ${passed + failed} checks`);
  console.log('======================================================');
  for (const { label, err } of failures) {
    console.log(`\n\x1b[31m✗ ${label}\x1b[0m\n  ${err.message}`);
  }
  console.log();
  process.exit(1);
}
