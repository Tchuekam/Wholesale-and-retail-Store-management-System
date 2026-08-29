import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'frontend', 'dist');
const ZIP_PATH = path.join(ROOT_DIR, 'netlify-deploy.zip');

const NETLIFY_TOKEN = 'nfp_xvs77XsthTbf7GjcpKQAzJttjNQdNjj436b6';
const SITE_ID = 'f20d31e2-ae64-438b-b6a5-963cee35e150'; // magida-pos

console.log('🚀 Packaging frontend/dist for Netlify deployment...');

if (!fs.existsSync(DIST_DIR)) {
  console.error('❌ frontend/dist not found! Run npm run build first.');
  process.exit(1);
}

// 1. Create zip of dist folder
if (fs.existsSync(ZIP_PATH)) fs.unlinkSync(ZIP_PATH);

if (process.platform === 'win32') {
  execSync(
    `powershell -Command "Compress-Archive -Path '${DIST_DIR}\\*' -DestinationPath '${ZIP_PATH}' -Force"`,
    { stdio: 'inherit' }
  );
} else {
  execSync(`cd "${DIST_DIR}" && zip -r "${ZIP_PATH}" .`, { stdio: 'inherit' });
}

console.log('📦 Uploading deploy bundle to Netlify...');

const zipBuffer = fs.readFileSync(ZIP_PATH);

try {
  const res = await fetch(`https://api.netlify.com/api/v1/sites/${SITE_ID}/deploys`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${NETLIFY_TOKEN}`,
      'Content-Type': 'application/zip',
    },
    body: zipBuffer,
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`Netlify API Error (${res.status}): ${errorText}`);
  }

  const deploy = await res.json();
  console.log('✅ NETLIFY DEPLOYMENT SUCCESSFUL!');
  console.log(`  Deploy ID:    ${deploy.id}`);
  console.log(`  State:        ${deploy.state}`);
  console.log(`  Live URL:     ${deploy.ssl_url || deploy.url || 'http://magida-pos.netlify.app'}`);
  console.log(`  Deploy URL:   ${deploy.deploy_ssl_url || deploy.deploy_url}`);
} catch (err) {
  console.error('❌ Netlify deployment failed:', err.message);
  process.exit(1);
} finally {
  if (fs.existsSync(ZIP_PATH)) {
    fs.unlinkSync(ZIP_PATH);
  }
}
