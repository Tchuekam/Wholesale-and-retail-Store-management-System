import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.resolve(rootDir, 'frontend', 'dist');
const zipPath = path.resolve(rootDir, 'frontend-dist.zip');
const NETLIFY_TOKEN = process.env.NETLIFY_AUTH_TOKEN || 'nfp_xvs77XsthTbf7GjcpKQAzJttjNQdNjj436b6';
const SITE_ID = process.env.NETLIFY_SITE_ID || 'f20d31e2-ae64-438b-b6a5-963cee35e150';

async function main() {
  console.log('Packaging frontend/dist for Netlify deployment...');
  
  if (!fs.existsSync(distDir)) {
    throw new Error('frontend/dist does not exist. Run "npm run build" first.');
  }

  if (fs.existsSync(zipPath)) {
    fs.unlinkSync(zipPath);
  }

  // Create zip file using PowerShell Compress-Archive
  execSync(`powershell -Command "Compress-Archive -Path '${distDir}/*' -DestinationPath '${zipPath}' -Force"`, {
    stdio: 'inherit',
  });

  const zipStats = fs.statSync(zipPath);
  console.log(`Zip created: ${zipPath} (${(zipStats.size / 1024).toFixed(1)} KB)`);

  console.log(`Deploying to Netlify site ${SITE_ID}...`);
  const fileStream = fs.createReadStream(zipPath);

  const res = await fetch(`https://api.netlify.com/api/v1/sites/${SITE_ID}/deploys`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${NETLIFY_TOKEN}`,
      'Content-Type': 'application/zip',
      'Content-Length': String(zipStats.size),
    },
    body: fs.readFileSync(zipPath),
    duplex: 'half',
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Deploy failed HTTP ${res.status}: ${errText}`);
  }

  const deploy = await res.json();
  console.log('====================================================');
  console.log(' ✓ NETLIFY DEPLOY SUCCESSFUL!');
  console.log(' Deploy ID:', deploy.id);
  console.log(' State:', deploy.state);
  console.log(' Live URL:', deploy.ssl_url || deploy.url);
  console.log('====================================================');

  // Clean up zip
  fs.unlinkSync(zipPath);
}

main().catch((err) => {
  console.error('Deploy error:', err);
  process.exit(1);
});
