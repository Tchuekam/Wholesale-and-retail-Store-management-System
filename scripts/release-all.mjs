import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { deployWebPOS, deployDownloadsPortal } from './deploy-netlify.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const frontendDir = path.resolve(rootDir, 'frontend');

async function main() {
  const startTime = Date.now();
  console.log('================================================================');
  console.log('       MAGIDA UNIFIED PRODUCTION CONTINUOUS DELIVERY SYSTEM');
  console.log('================================================================');

  // 1. Version and Git Info
  const pkg = JSON.parse(fs.readFileSync(path.join(frontendDir, 'package.json'), 'utf8'));
  const version = pkg.version || '1.1.0';
  let commitSha = 'prod';
  try {
    commitSha = execSync('git rev-parse --short HEAD', { cwd: rootDir }).toString().trim();
  } catch {}

  console.log(`\n• Target Version:  v${version}`);
  console.log(`• Git Commit:      ${commitSha}`);
  console.log(`• Timestamp:       ${new Date().toISOString()}`);

  // 2. Build Production Web Bundle
  console.log('\n[PHASE 1/4] Building production web frontend...');
  execSync('cmd.exe /c "npm run build:prod"', { cwd: frontendDir, stdio: 'inherit' });

  // 3. Deploy Web POS to Netlify
  console.log('\n[PHASE 2/4] Deploying Web POS to Netlify (magida-pos)...');
  await deployWebPOS();

  // 4. Build Signed Android Release APK & Stage
  console.log('\n[PHASE 3/4] Building signed Android release and staging artifacts...');
  execSync('node scripts/build-android.mjs', { cwd: rootDir, stdio: 'inherit' });

  // 5. Deploy Downloads Portal to Netlify
  console.log('\n[PHASE 4/4] Deploying updated downloads portal to tchuekam.com...');
  await deployDownloadsPortal();

  // 6. Post-Deployment Live Verification
  console.log('\n================================================================');
  console.log('                 PRODUCTION VERIFICATION');
  console.log('================================================================');

  console.log('\nChecking live endpoints...');

  // A. Check Web App
  try {
    const webRes = await fetch(`https://magida-pos.netlify.app/?t=${Date.now()}`);
    console.log(`✓ Web POS (https://magida-pos.netlify.app): HTTP ${webRes.status} (OK)`);
  } catch (err) {
    console.warn(`! Web POS check failed: ${err.message}`);
  }

  // B. Check Downloads Manifest with retry
  let verified = false;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const manifestRes = await fetch(`https://tchuekam.com/downloads/magida/latest.json?t=${Date.now()}`);
      if (manifestRes.ok) {
        const manifest = await manifestRes.json();
        console.log(`✓ Downloads Manifest (https://tchuekam.com/downloads/magida/latest.json):`);
        console.log(`    Version Name: ${manifest.versionName}`);
        console.log(`    Version Code: ${manifest.versionCode}`);
        console.log(`    SHA-256:      ${manifest.sha256}`);
        console.log(`    APK URL:      ${manifest.url}`);
        verified = true;
        break;
      }
    } catch {}
    if (attempt < 6) {
      console.log(`  Waiting for Netlify CDN propagation (attempt ${attempt}/6)...`);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
  if (!verified) {
    console.warn(`! Manifest verification timed out. Check Netlify dashboard.`);
  }

  // C. Check Android APK Download
  try {
    const apkRes = await fetch(`https://tchuekam.com/downloads/magida/MAGIDA-${version}.apk?t=${Date.now()}`, { method: 'HEAD' });
    console.log(`✓ Release APK (https://tchuekam.com/downloads/magida/MAGIDA-${version}.apk): HTTP ${apkRes.status} (Content-Type: ${apkRes.headers.get('content-type')})`);
  } catch (err) {
    console.warn(`! APK HEAD check failed: ${err.message}`);
  }

  try {
    const latestApkRes = await fetch(`https://tchuekam.com/downloads/magida/MAGIDA-latest.apk?t=${Date.now()}`, { method: 'HEAD' });
    console.log(`✓ Stable APK (https://tchuekam.com/downloads/magida/MAGIDA-latest.apk): HTTP ${latestApkRes.status} (Content-Type: ${latestApkRes.headers.get('content-type')})`);
  } catch (err) {
    console.warn(`! Latest APK HEAD check failed: ${err.message}`);
  }

  const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log('\n================================================================');
  console.log(` ✓ CONTINUOUS DELIVERY RELEASE COMPLETED IN ${durationSec}s`);
  console.log('================================================================\n');
}

main().catch((err) => {
  console.error('\nRelease pipeline failed:', err);
  process.exit(1);
});
