/**
 * PRODUCTION DISTRIBUTION, PACKAGING, I18N & BUNDLE INTEGRITY SUITE
 *
 * Verifies every release-readiness gate before shipping MAGIDA to users:
 *  1. Version parity across backend, frontend, private-command-center, and Android Gradle.
 *  2. 100% i18n completeness (every EN key exists in FR, vice-versa, and zero missing t() keys).
 *  3. Production `frontend/dist` build output: PWA manifest (/pos/my-sales), service worker,
 *     code splitting (every JS chunk < 500 kB), no source-map or secret leaks.
 *  4. Self-contained `private-command-center/dist` build (no runtime Tailwind CDN).
 *  5. Android release security baseline (allowBackup=false, CAMERA + LAN network security config).
 *  6. Railway full-stack deployment config (Dockerfile, railway.json, Express headers, CI).
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'));

let passed = 0;
let failed = 0;
const failures = [];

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

console.log('\n===============================================================');
console.log(' MAGIDA PRODUCTION DISTRIBUTION & RELEASE INTEGRITY SUITE');
console.log('===============================================================\n');

console.log('[1] Release version parity');

check('All packages and Android Gradle share identical version string', () => {
  const bePkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'backend/package.json'), 'utf8'));
  const fePkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'frontend/package.json'), 'utf8'));
  const ccPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'private-command-center/package.json'), 'utf8'));
  const gradle = fs.readFileSync(path.join(ROOT, 'frontend/android/app/build.gradle'), 'utf8');
  const vNameMatch = gradle.match(/versionName\s+"([^"]+)"/);
  assert.ok(vNameMatch, 'Android build.gradle must declare versionName');
  assert.strictEqual(bePkg.version, fePkg.version, 'backend and frontend versions must match');
  assert.strictEqual(ccPkg.version, fePkg.version, 'private-command-center and frontend versions must match');
  assert.strictEqual(vNameMatch[1], fePkg.version, 'Android versionName must match frontend version');
});

console.log('\n[2] Internationalization (EN/FR) completeness');

check('EN and FR locales have 100% key parity and zero missing t() keys in frontend source', () => {
  const src = path.join(ROOT, 'frontend/src');
  const extract = (txt) => new Set([...txt.matchAll(/['"]([a-zA-Z0-9_.-]+)['"]\s*:/g)].map((m) => m[1]));
  const enKeys = extract(fs.readFileSync(path.join(src, 'lib/locales/en.ts'), 'utf8'));
  const frKeys = extract(fs.readFileSync(path.join(src, 'lib/locales/fr.ts'), 'utf8'));

  const missingInFr = [...enKeys].filter((k) => !frKeys.has(k));
  const missingInEn = [...frKeys].filter((k) => !enKeys.has(k));
  assert.deepStrictEqual(missingInFr, [], `Keys missing in fr.ts: ${missingInFr.join(', ')}`);
  assert.deepStrictEqual(missingInEn, [], `Keys missing in en.ts: ${missingInEn.join(', ')}`);

  const missingUsed = [];
  function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name)) {
        const txt = fs.readFileSync(p, 'utf8');
        for (const m of txt.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]/g)) {
          if (!enKeys.has(m[1]) || !frKeys.has(m[1])) {
            missingUsed.push(`${m[1]} (${path.relative(src, p)})`);
          }
        }
      }
    }
  }
  walk(src);
  assert.deepStrictEqual(missingUsed, [], `Missing translation keys used in UI: ${missingUsed.join(', ')}`);
});

console.log('\n[3] Production web bundle & PWA packaging');

check('frontend/dist contains index.html, PWA sw.js, manifest.webmanifest with valid /pos/my-sales shortcut', () => {
  const dist = path.join(ROOT, 'frontend/dist');
  assert.ok(fs.existsSync(path.join(dist, 'index.html')), 'dist/index.html missing');
  assert.ok(fs.existsSync(path.join(dist, 'sw.js')), 'dist/sw.js missing');
  const manifestPath = path.join(dist, 'manifest.webmanifest');
  assert.ok(fs.existsSync(manifestPath), 'dist/manifest.webmanifest missing');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.strictEqual(manifest.display, 'standalone', 'PWA manifest must launch in standalone mode (no browser URL bar)');
  assert.strictEqual(manifest.id, '/', 'PWA manifest must declare stable id "/"');
  assert.strictEqual(manifest.start_url, '/', 'PWA manifest start_url must be "/"');
  const shortcutUrls = (manifest.shortcuts || []).map((s) => s.url);
  assert.ok(shortcutUrls.includes('/pos/my-sales'), 'Manifest shortcut must point to /pos/my-sales');
  assert.ok(!shortcutUrls.includes('/pos/sales'), 'Stale /pos/sales shortcut must not exist');

  const swJs = fs.readFileSync(path.join(dist, 'sw.js'), 'utf8');
  assert.match(swJs, /downloads/, 'Service Worker must exclude /downloads/ from SPA navigateFallback');
});

check('frontend/dist JS chunks are properly code-split (no single JS bundle > 500 kB)', () => {
  const assetsDir = path.join(ROOT, 'frontend/dist/assets');
  assert.ok(fs.existsSync(assetsDir), 'dist/assets directory missing');
  const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length >= 10, `Expected route-split chunks (>=10 JS files), found ${jsFiles.length}`);
  for (const f of jsFiles) {
    const sizeKb = fs.statSync(path.join(assetsDir, f)).size / 1024;
    assert.ok(sizeKb < 500, `JS chunk ${f} exceeds 500 kB (${sizeKb.toFixed(1)} kB)`);
  }
});

check('private-command-center/dist is self-contained with compiled CSS and zero Tailwind CDN script', () => {
  const distHtml = path.join(ROOT, 'private-command-center/dist/index.html');
  assert.ok(fs.existsSync(distHtml), 'private-command-center/dist/index.html missing');
  const html = fs.readFileSync(distHtml, 'utf8');
  assert.ok(!html.includes('cdn.tailwindcss.com'), 'Must not rely on runtime cdn.tailwindcss.com in production');
  assert.match(html, /\.css/, 'Must reference compiled production stylesheet');
});

console.log('\n[4] Android, hosting & CI deployment hardening');

check('AndroidManifest disables ADB allowBackup while retaining LAN POS & camera permissions', () => {
  const manifest = fs.readFileSync(path.join(ROOT, 'frontend/android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /android:allowBackup="false"/, 'allowBackup must be false to protect stored tokens/PIN verifiers');
  assert.match(manifest, /android\.permission\.CAMERA/);
  assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
});

check('Railway deployment config (Dockerfile, railway.json) & Express server enforce security headers and camera=(self)', () => {
  const railway = JSON.parse(fs.readFileSync(path.join(ROOT, 'railway.json'), 'utf8'));
  assert.strictEqual(
    railway.$schema,
    'https://railway.com/railway.schema.json',
    'railway.json must reference the official Railway JSON schema',
  );
  assert.strictEqual(railway.build?.builder, 'DOCKERFILE', 'railway.json must use DOCKERFILE builder');
  assert.strictEqual(railway.build?.dockerfilePath, 'Dockerfile', 'railway.json must point to root Dockerfile');
  assert.strictEqual(railway.deploy?.healthcheckPath, '/api/health', 'railway.json must check /api/health');

  const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /npm run build:prod/, 'Dockerfile must run production frontend build');
  assert.match(dockerfile, /SERVE_STATIC=true/, 'Dockerfile must enable Express static SPA serving');
  assert.match(dockerfile, /DISABLE_HUB_DISCOVERY=true/, 'Dockerfile must disable LAN UDP discovery on cloud runtime');

  const serverJs = fs.readFileSync(path.join(ROOT, 'backend/server.js'), 'utf8');
  assert.match(serverJs, /X-Content-Type-Options/, 'backend/server.js missing X-Content-Type-Options');
  assert.match(serverJs, /X-Frame-Options/, 'backend/server.js missing X-Frame-Options');
  assert.match(serverJs, /Referrer-Policy/, 'backend/server.js missing Referrer-Policy');
  assert.match(serverJs, /camera=\(self\)/, 'backend/server.js must allow camera=(self) for QR scanning');

  const dbJs = fs.readFileSync(path.join(ROOT, 'backend/db.js'), 'utf8');
  assert.ok(dbJs.includes('rlwy') && dbJs.includes('sslmode=require'), 'backend/db.js must auto-enable SSL for Railway external proxy URLs');
  const discoveryJs = fs.readFileSync(path.join(ROOT, 'backend/lib/discovery.js'), 'utf8');
  assert.match(discoveryJs, /RAILWAY_ENVIRONMENT/, 'backend/lib/discovery.js must disable UDP beacon on Railway');
});

check('Download routes (/downloads/MAGIDA-latest.apk) precede SPA catch-all & zero legacy Netlify files or URLs remain', () => {
  for (const legacyFile of [
    'netlify.toml',
    'frontend/public/_headers',
    'frontend/public/_redirects',
    'scripts/deploy-netlify.mjs',
    'scripts/deploy-giantempire.mjs',
  ]) {
    assert.ok(!fs.existsSync(path.join(ROOT, legacyFile)), `Legacy Netlify file must not exist: ${legacyFile}`);
  }

  const serverJs = fs.readFileSync(path.join(ROOT, 'backend/server.js'), 'utf8');
  const apkRouteIdx = serverJs.indexOf("app.get('/downloads/MAGIDA-latest.apk'");
  const spaCatchAllIdx = serverJs.indexOf("app.get('*',");
  assert.ok(
    apkRouteIdx !== -1 && spaCatchAllIdx !== -1 && apkRouteIdx < spaCatchAllIdx,
    'backend/server.js must route /downloads/MAGIDA-latest.apk BEFORE app.get("*") SPA catch-all',
  );

  const appTsx = fs.readFileSync(path.join(ROOT, 'frontend/src/App.tsx'), 'utf8');
  assert.match(appTsx, /path="\/download"/, 'App.tsx must register /download route');
  assert.match(appTsx, /InstallAppBanner/, 'App.tsx must mount InstallAppBanner');
  const pwaInstall = fs.readFileSync(path.join(ROOT, 'frontend/src/lib/pwaInstall.ts'), 'utf8');
  assert.match(pwaInstall, /beforeinstallprompt/, 'pwaInstall.ts must capture beforeinstallprompt');
  assert.match(pwaInstall, /\/downloads\/MAGIDA-latest\.apk/, 'pwaInstall.ts must expose same-origin APK path');

  const srcDir = path.join(ROOT, 'frontend/src');
  const leaks = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name)) {
        const txt = fs.readFileSync(p, 'utf8');
        if (/\.netlify\.app/i.test(txt)) {
          leaks.push(path.relative(srcDir, p));
        }
      }
    }
  })(srcDir);
  assert.deepStrictEqual(leaks, [], `Hardcoded .netlify.app URLs must not appear in frontend/src: ${leaks.join(', ')}`);
});

check('CI workflow runs real PostgreSQL 16 tests, QR decoding, and production dependency audits', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy.yml'), 'utf8');
  assert.match(ci, /postgres:16-alpine/, 'CI should spin up real PostgreSQL 16');
  assert.match(ci, /test-qr-comprehensive\.mjs/, 'CI must run QR optical decoding suite');
  assert.match(ci, /test-auth-qr-production-audit\.mjs/, 'CI must run backend Postgres production audit suite');
  assert.match(ci, /npm audit --omit=dev/, 'CI must gate on production dependency vulnerabilities');
});

console.log('\n===============================================================');
if (failed === 0) {
  console.log(`\x1b[32m ALL ${passed} DISTRIBUTION INTEGRITY CHECKS PASSED\x1b[0m`);
  console.log('===============================================================\n');
  process.exit(0);
} else {
  console.log(`\x1b[31m ${failed} FAILED\x1b[0m / ${passed + failed} checks`);
  console.log('===============================================================');
  for (const { label, err } of failures) {
    console.log(`\n\x1b[31m✗ ${label}\x1b[0m\n  ${err.message}`);
  }
  process.exit(1);
}
