import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const MAKE_ZIP_SCRIPT = path.join(ROOT_DIR, 'scripts', 'make-zip.py');
const NETLIFY_TOKEN = process.env.NETLIFY_AUTH_TOKEN || process.env.NETLIFY_TOKEN || '';

const GIANT_CANDIDATES = [
  process.env.GIANTEMPIRE_DIR,
  path.resolve(ROOT_DIR, '..', 'GIANTEMPIRE'),
  path.resolve(ROOT_DIR, '..', '..', 'GIANTEMPIRE'),
  'C:\\Users\\Rostand\\Documents\\GitHub\\GIANTEMPIRE',
  'C:\\Users\\Rostand\\Downloads\\GIANTEMPIRE',
];

function createZip(sourceDir, zipPath) {
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  console.log(`📦 Creating clean POSIX archive for ${sourceDir} -> ${zipPath}...`);
  execSync(`python "${MAKE_ZIP_SCRIPT}" "${sourceDir}" "${zipPath}"`, { stdio: 'inherit' });
}

function uploadZipToNetlify(siteId, zipPath) {
  if (!NETLIFY_TOKEN) {
    throw new Error('NETLIFY_AUTH_TOKEN (or NETLIFY_TOKEN) environment variable is required to deploy to Netlify.');
  }
  console.log(`🚀 Uploading ${zipPath} to Netlify site ${siteId}...`);
  const curlCmd = `curl.exe -s -S -X POST -H "Authorization: Bearer ${NETLIFY_TOKEN}" -H "Content-Type: application/zip" --data-binary "@${zipPath.replace(/\\/g, '/')}" "https://api.netlify.com/api/v1/sites/${siteId}/deploys"`;
  const resText = execSync(curlCmd).toString();
  const deploy = JSON.parse(resText);
  if (!deploy.id) {
    throw new Error(`Netlify Deploy Error: ${resText}`);
  }
  return deploy;
}

/**
 * Stage the signed Android APK + latest.json directly inside frontend/dist/downloads/
 * so Netlify serves `/downloads/MAGIDA-latest.apk` directly from its own CDN
 * without committing multi-MB binary APKs into git.
 */
export function stageApkForWebPOS(distDir = path.join(ROOT_DIR, 'frontend', 'dist')) {
  const targetDir = path.join(distDir, 'downloads');
  const sourceCandidates = [
    path.join(ROOT_DIR, 'frontend', 'public', 'downloads'),
    ...GIANT_CANDIDATES.filter(Boolean).map((dir) => path.join(dir, 'static', 'downloads', 'magida')),
  ];

  const sourceDir = sourceCandidates.find(
    (dir) => fs.existsSync(path.join(dir, 'MAGIDA-latest.apk')),
  );

  if (!sourceDir) {
    console.log('ℹ️  No local MAGIDA-latest.apk found to stage; Netlify will proxy /downloads/* fallback.');
    return false;
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const apkSrc = path.join(sourceDir, 'MAGIDA-latest.apk');
  const apkDst = path.join(targetDir, 'MAGIDA-latest.apk');
  fs.copyFileSync(apkSrc, apkDst);

  const manifestSrc = path.join(sourceDir, 'latest.json');
  const manifestDst = path.join(targetDir, 'latest.json');
  if (fs.existsSync(manifestSrc)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestSrc, 'utf8'));
      manifest.url = '/downloads/MAGIDA-latest.apk';
      fs.writeFileSync(manifestDst, JSON.stringify(manifest, null, 2));
    } catch {
      fs.copyFileSync(manifestSrc, manifestDst);
    }
  }

  const sizeMb = (fs.statSync(apkDst).size / (1024 * 1024)).toFixed(2);
  console.log(`📱 Staged signed Android APK (${sizeMb} MB) -> ${apkDst}`);
  return true;
}

export async function deployWebPOS() {
  const DIST_DIR = path.join(ROOT_DIR, 'frontend', 'dist');
  const ZIP_PATH = path.join(ROOT_DIR, 'netlify-deploy.zip');
  const SITE_ID = process.env.NETLIFY_SITE_ID || 'f20d31e2-ae64-438b-b6a5-963cee35e150'; // magida-pos

  console.log('\n🚀 Deploying Web POS (magida-pos) to Netlify...');
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error('frontend/dist not found! Run npm run build first.');
  }

  stageApkForWebPOS(DIST_DIR);
  createZip(DIST_DIR, ZIP_PATH);

  try {
    const deploy = uploadZipToNetlify(SITE_ID, ZIP_PATH);
    console.log('✅ NETLIFY WEB POS DEPLOYMENT SUCCESSFUL!');
    console.log(`  Deploy ID:    ${deploy.id}`);
    console.log(`  State:        ${deploy.state}`);
    console.log(`  Live URL:     ${deploy.ssl_url || deploy.url || 'https://magida-pos.netlify.app'}`);
    return deploy;
  } finally {
    if (fs.existsSync(ZIP_PATH)) {
      fs.unlinkSync(ZIP_PATH);
    }
  }
}

export async function deployDownloadsPortal() {
  const giantEmpireDir = GIANT_CANDIDATES.find((p) => p && fs.existsSync(p));
  if (!giantEmpireDir) {
    throw new Error('GIANTEMPIRE directory not found');
  }

  const SITE_ID = 'f73ff7af-2257-4a51-b9d0-9c99450997b4'; // giantechempire / tchuekam.com
  const BUILD_DIR = path.join(giantEmpireDir, 'build');
  const ZIP_PATH = path.join(giantEmpireDir, 'giantempire-deploy.zip');

  // 1. Ensure static/_headers exists
  const headersPath = path.join(giantEmpireDir, 'static', '_headers');
  const headersContent = `# Netlify headers for tchuekam.com

# Release manifests - must revalidate immediately so app update checks are fresh
/downloads/magida/latest.json
  Cache-Control: no-cache, no-store, must-revalidate
  Access-Control-Allow-Origin: *
  Content-Type: application/json

# Versioned Android APK binaries - permanent cache with direct download disposition
/downloads/magida/MAGIDA-*.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment
  Access-Control-Allow-Origin: *
  Cache-Control: public, max-age=31536000, immutable

# Stable latest Android APK alias - 1 hour cache
/downloads/magida/MAGIDA-latest.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment; filename="MAGIDA-latest.apk"
  Access-Control-Allow-Origin: *
  Cache-Control: public, max-age=3600, must-revalidate

# OTA Web Bundles
/downloads/magida/web/*
  Access-Control-Allow-Origin: *
  Cache-Control: public, max-age=31536000, immutable
`;
  fs.writeFileSync(headersPath, headersContent);

  // 2. Build Docusaurus site
  console.log('\n🏗️  Building GIANTEMPIRE Docusaurus website...');
  execSync('cmd.exe /c "npm run build"', { cwd: giantEmpireDir, stdio: 'inherit' });

  // 3. Zip build directory with forward slashes
  createZip(BUILD_DIR, ZIP_PATH);

  // 4. Upload to Netlify
  try {
    const deploy = uploadZipToNetlify(SITE_ID, ZIP_PATH);
    console.log('✅ NETLIFY GIANTEMPIRE DEPLOYED SUCCESSFULLY!');
    console.log(`  Deploy ID:  ${deploy.id}`);
    console.log(`  State:      ${deploy.state}`);
    console.log(`  Live URL:   ${deploy.ssl_url || deploy.url || 'https://tchuekam.com'}`);
    return deploy;
  } finally {
    if (fs.existsSync(ZIP_PATH)) {
      fs.unlinkSync(ZIP_PATH);
    }
  }
}

// Standalone execution
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  if (process.argv.includes('--stage-only')) {
    stageApkForWebPOS();
  } else {
    deployWebPOS().catch((err) => {
      console.error('❌ Deploy failed:', err);
      process.exit(1);
    });
  }
}


