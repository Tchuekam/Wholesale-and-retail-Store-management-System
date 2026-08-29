#!/usr/bin/env node
/**
 * MAGIDA — Web Bundle Packaging & Publishing Tool
 *
 * Usage:
 *   node scripts/publish-web-bundle.mjs [channel] [version] [notes]
 *
 * Example:
 *   node scripts/publish-web-bundle.mjs production 1.5.1 "Fix barcode scanner latency and optimize till sync"
 *
 * What this script does:
 *   1. Builds the frontend (`npm run build` inside frontend/)
 *   2. Packages `frontend/dist` into a release zip: `magida-web-bundle-<version>.zip`
 *   3. Computes the SHA-256 hash of the zip
 *   4. Generates `web-bundle-manifest.json` compliant with Magida's OTA updater
 *   5. Outputs instructions/payload ready to sync to tchuekam.com / CDN
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const DIST_DIR = path.join(FRONTEND_DIR, 'dist');
const OUTPUT_DIR = path.join(ROOT_DIR, 'release-bundles');

const channel = process.argv[2] || 'production';
const version = process.argv[3] || process.env.npm_package_version || '1.5.0';
const notes = process.argv[4] || `Hotfix release v${version}`;
const minShellVersion = '1.0.0';

console.log('========================================');
console.log('  MAGIDA OTA WEB BUNDLE PUBLISHER');
console.log('========================================');
console.log(`Channel:           ${channel}`);
console.log(`Bundle Version:    ${version}`);
console.log(`Min Shell Version: ${minShellVersion}`);
console.log(`Notes:             ${notes}`);
console.log('----------------------------------------\n');

// 1. Build frontend
console.log('📦 Step 1: Building frontend...');
try {
  execSync('npm run build', { cwd: FRONTEND_DIR, stdio: 'inherit' });
} catch (err) {
  console.error('❌ Build failed:', err.message);
  process.exit(1);
}

if (!fs.existsSync(DIST_DIR)) {
  console.error('❌ dist directory not found after build!');
  process.exit(1);
}

// 2. Ensure output directory
if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const zipFileName = `magida-web-v${version}-${channel}.zip`;
const zipFilePath = path.join(OUTPUT_DIR, zipFileName);

// Remove existing zip if any
if (fs.existsSync(zipFilePath)) {
  fs.unlinkSync(zipFilePath);
}

// 3. Create zip
console.log('\n📦 Step 2: Creating bundle archive...');
try {
  // PowerShell Compress-Archive on Windows, zip on Linux/Mac
  if (process.platform === 'win32') {
    execSync(
      `powershell -Command "Compress-Archive -Path '${DIST_DIR}\\*' -DestinationPath '${zipFilePath}' -Force"`,
      { stdio: 'inherit' }
    );
  } else {
    execSync(`cd "${DIST_DIR}" && zip -r "${zipFilePath}" .`, { stdio: 'inherit' });
  }
} catch (err) {
  console.error('❌ Archive creation failed:', err.message);
  process.exit(1);
}

// 4. Compute SHA-256 hash
console.log('\n🔒 Step 3: Computing cryptographic SHA-256 hash...');
const fileBuffer = fs.readFileSync(zipFilePath);
const hashSum = crypto.createHash('sha256');
hashSum.update(fileBuffer);
const sha256 = hashSum.digest('hex');
const stats = fs.statSync(zipFilePath);
const sizeMB = (stats.size / (1024 * 1024)).toFixed(2);

console.log(`  Size:   ${sizeMB} MB (${stats.size} bytes)`);
console.log(`  SHA256: ${sha256}`);

// 5. Generate Manifest
console.log('\n📋 Step 4: Generating web-bundle-manifest.json...');
const channelPath = channel === 'production' ? '' : `/${channel}`;
const manifest = {
  bundleVersion: version,
  minShellVersion,
  bundleHash: `sha256:${sha256}`,
  url: `https://tchuekam.com/downloads/magida/web${channelPath}/${zipFileName}`,
  size: `${sizeMB} MB`,
  sizeBytes: stats.size,
  notes,
  channel,
  releasedAt: new Date().toISOString(),
};

const manifestPath = path.join(OUTPUT_DIR, 'web-bundle-manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

console.log('\n✅ BUNDLE READY FOR DISTRIBUTION:');
console.log(`  Archive:  ${zipFilePath}`);
console.log(`  Manifest: ${manifestPath}`);
console.log('\n🚀 Upload both files to:');
console.log(`  https://tchuekam.com/downloads/magida/web${channelPath}/`);
