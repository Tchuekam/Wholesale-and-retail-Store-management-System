import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const frontendDist = path.resolve(rootDir, 'frontend', 'dist');

const GIANT_CANDIDATES = [
  process.env.GIANTEMPIRE_DIR,
  path.resolve(rootDir, '..', '..', 'GIANTEMPIRE'),
  path.resolve(rootDir, '..', 'GIANTEMPIRE'),
  'C:\\Users\\Rostand\\Downloads\\GIANTEMPIRE',
];
const giantEmpireDir = GIANT_CANDIDATES.find((p) => p && fs.existsSync(p));

/**
 * Netlify credentials come from the environment only.
 *
 * A personal access token used to be hardcoded here as a fallback. It is a live
 * credential in a tracked file, so it lives in the git history of every clone
 * and every branch, and rotating it silently turns this script into a confusing
 * 401 rather than an honest "no token". Read it from the environment and say so
 * plainly when it is missing:
 *
 *   PowerShell:  $env:NETLIFY_AUTH_TOKEN = '<token>'; node scripts/deploy-netlify.mjs
 *   bash:        NETLIFY_AUTH_TOKEN=<token> node scripts/deploy-netlify.mjs
 */
const NETLIFY_TOKEN = process.env.NETLIFY_AUTH_TOKEN;
if (!NETLIFY_TOKEN) {
  console.error('NETLIFY_AUTH_TOKEN is not set.');
  console.error('Create one at https://app.netlify.com/user/applications#personal-access-tokens');
  console.error('then set it in your shell before running this script.');
  process.exit(1);
}

/** Keep the token out of anything that can reach a log or a CI transcript. */
function redact(text) {
  return String(text).split(NETLIFY_TOKEN).join('***');
}

const SITES = {
  pos: {
    id: process.env.NETLIFY_SITE_ID || 'f20d31e2-ae64-438b-b6a5-963cee35e150',
    name: 'MAGIDA Web POS',
    url: 'https://magida-pos.netlify.app',
  },
  portal: {
    id: 'f73ff7af-2257-4a51-b9d0-9c99450997b4',
    name: 'TchueKAM Portal & Downloads',
    url: 'https://tchuekam.com',
  },
};

async function deployDirectory(dirPath, siteId, siteName) {
  console.log(`\n====================================================`);
  console.log(` Deploying ${siteName} to Netlify (${siteId})...`);
  console.log(` Source: ${dirPath}`);
  console.log(`====================================================`);

  if (!fs.existsSync(dirPath)) {
    throw new Error(`Directory ${dirPath} does not exist.`);
  }

  const zipPath = path.resolve(rootDir, `deploy-${siteId.slice(0, 8)}.zip`);
  if (fs.existsSync(zipPath)) {
    fs.unlinkSync(zipPath);
  }

  // Compress directory contents into zip recursively with clean relative paths
  execSync(`python "${path.resolve(rootDir, 'scripts', 'make-zip.py')}" "${dirPath}" "${zipPath}"`, {
    stdio: 'inherit',
  });

  const zipStats = fs.statSync(zipPath);
  console.log(`Zip archive created: ${(zipStats.size / (1024 * 1024)).toFixed(2)} MB`);

  console.log(`Uploading build archive to Netlify API via curl...`);
  const curlCmd = `curl.exe -s -S -X POST "https://api.netlify.com/api/v1/sites/${siteId}/deploys" -H "Authorization: Bearer ${NETLIFY_TOKEN}" -H "Content-Type: application/zip" --data-binary "@${zipPath}"`;
  
  let responseText = '';
  try {
    responseText = execSync(curlCmd, { maxBuffer: 10 * 1024 * 1024 }).toString();
  } catch (err) {
    // err.message echoes the whole command, Authorization header included.
    throw new Error(`Deploy curl command failed: ${redact(err.message)}`);
  } finally {
    // Clean up temporary zip
    try {
      fs.unlinkSync(zipPath);
    } catch {}
  }

  let deploy;
  try {
    deploy = JSON.parse(responseText);
  } catch {
    throw new Error(`Invalid JSON response from Netlify: ${redact(responseText)}`);
  }

  if (deploy.error || deploy.message) {
    throw new Error(`Netlify deploy error: ${deploy.message || JSON.stringify(deploy)}`);
  }

  console.log('✓ Netlify Deploy Succeeded!');
  console.log('  Deploy ID:', deploy.id);
  console.log('  State:    ', deploy.state);
  console.log('  Live URL: ', deploy.ssl_url || deploy.url);

  return deploy;
}

export async function deployWebPOS() {
  // Ensure frontend is built
  if (!fs.existsSync(path.join(frontendDist, 'index.html'))) {
    console.log('Building frontend production bundle...');
    execSync('cmd.exe /c "npm run build:prod"', { cwd: path.resolve(rootDir, 'frontend'), stdio: 'inherit' });
  }
  return deployDirectory(frontendDist, SITES.pos.id, SITES.pos.name);
}

export async function deployDownloadsPortal() {
  if (!giantEmpireDir) {
    console.warn('GIANTEMPIRE directory not found. Skipping portal deploy.');
    return null;
  }
  console.log('Building GIANTEMPIRE Docusaurus site...');
  execSync('cmd.exe /c "npm run build"', { cwd: giantEmpireDir, stdio: 'inherit' });

  const buildDir = path.resolve(giantEmpireDir, 'build');
  return deployDirectory(buildDir, SITES.portal.id, SITES.portal.name);
}

async function main() {
  const args = process.argv.slice(2);
  const doPortal = args.includes('--portal') || args.includes('--site') || args.includes('--all');
  const doPOS = args.includes('--pos') || args.includes('--app') || args.includes('--all') || (!doPortal && !args.length);

  if (doPOS) {
    await deployWebPOS();
  }
  if (doPortal) {
    await deployDownloadsPortal();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Deployment error:', err);
    process.exit(1);
  });
}
