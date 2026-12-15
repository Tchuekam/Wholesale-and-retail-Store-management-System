import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const frontendDir = path.resolve(rootDir, 'frontend');

async function main() {
  const startTime = Date.now();
  console.log('================================================================');
  console.log('       MAGIDA UNIFIED PRODUCTION CONTINUOUS DELIVERY SYSTEM');
  console.log('================================================================');

  const pkg = JSON.parse(fs.readFileSync(path.join(frontendDir, 'package.json'), 'utf8'));
  const version = pkg.version || '1.5.0';
  let commitSha = 'prod';
  try {
    commitSha = execSync('git rev-parse --short HEAD', { cwd: rootDir }).toString().trim();
  } catch {}

  console.log(`\n• Target Version:  v${version}`);
  console.log(`• Git Commit:      ${commitSha}`);
  console.log(`• Timestamp:       ${new Date().toISOString()}`);

  console.log('\n[PHASE 1/3] Building production web frontend...');
  execSync('npm run build:prod', { cwd: frontendDir, stdio: 'inherit' });

  console.log('\n[PHASE 2/3] Deploying full-stack MAGIDA (API + Web POS) to Railway...');
  execSync('railway up --detach', { cwd: rootDir, stdio: 'inherit' });

  const publicUrl = (process.env.MAGIDA_PUBLIC_URL || '').replace(/\/+$/, '');
  if (publicUrl) {
    console.log(`\n[PHASE 3/3] Verifying live Railway deployment (${publicUrl})...`);
    for (let attempt = 1; attempt <= 6; attempt++) {
      try {
        const res = await fetch(`${publicUrl}/api/health?t=${Date.now()}`);
        if (res.ok) {
          const body = await res.json();
          console.log(`✓ Railway Health OK: v${body.version} (commit ${body.commit}, db=${body.database?.status})`);
          break;
        }
      } catch {}
      if (attempt < 6) {
        console.log(`  Waiting for Railway rollout (attempt ${attempt}/6)...`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  } else {
    console.log('\n[PHASE 3/3] Set MAGIDA_PUBLIC_URL to verify live /api/health after rollout.');
  }

  const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log('\n================================================================');
  console.log(` ✓ RAILWAY RELEASE COMPLETED IN ${durationSec}s`);
  console.log('================================================================\n');
}

main().catch((err) => {
  console.error('\nRelease pipeline failed:', err);
  process.exit(1);
});
