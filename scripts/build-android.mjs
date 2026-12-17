import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const frontendDir = path.resolve(rootDir, 'frontend');
const androidDir = path.resolve(frontendDir, 'android');

const GIANT_CANDIDATES = [
  process.env.GIANTEMPIRE_DIR,
  path.resolve(rootDir, '..', '..', 'GIANTEMPIRE'),
  path.resolve(rootDir, '..', 'GIANTEMPIRE'),
  'C:\\Users\\Rostand\\Downloads\\GIANTEMPIRE',
];
const giantEmpireDir = GIANT_CANDIDATES.find((p) => p && fs.existsSync(p));

// JDK and Android SDK auto-discovery
const JDK_CANDIDATES = [
  process.env.JAVA_HOME,
  'C:\\Users\\Rostand\\android-build-tools\\jdk-17.0.20+8',
  'C:\\Program Files\\Android\\Android Studio\\jbr',
  'C:\\Program Files\\Java\\jdk-17',
];
const SDK_CANDIDATES = [
  process.env.ANDROID_HOME,
  process.env.ANDROID_SDK_ROOT,
  'C:\\Users\\Rostand\\AppData\\Local\\Android\\Sdk',
];

const javaHome = JDK_CANDIDATES.find((p) => p && fs.existsSync(path.join(p, 'bin', 'java.exe')));
const androidHome = SDK_CANDIDATES.find((p) => p && fs.existsSync(p));

if (!javaHome) {
  console.error('Error: Could not find valid JDK 17 installation.');
  process.exit(1);
}
if (!androidHome) {
  console.error('Error: Could not find valid Android SDK installation.');
  process.exit(1);
}

console.log('====================================================');
console.log(' MAGIDA ANDROID RELEASE BUILD PIPELINE');
console.log('====================================================');
console.log(` JDK:         ${javaHome}`);
console.log(` Android SDK: ${androidHome}`);

const env = {
  ...process.env,
  JAVA_HOME: javaHome,
  ANDROID_HOME: androidHome,
  PATH: `${path.join(javaHome, 'bin')};${process.env.PATH}`,
};

const pkg = JSON.parse(fs.readFileSync(path.join(frontendDir, 'package.json'), 'utf8'));
const version = pkg.version || '1.1.0';
console.log(` Target Release Version: v${version}`);

// 1. Sync Android build.gradle versionCode and versionName
console.log('\n[1/5] Synchronizing Gradle version...');
execSync(`node scripts/sync-version.mjs`, { cwd: frontendDir, stdio: 'inherit' });

// 2. Build mobile web assets
console.log('\n[2/5] Compiling mobile web bundle (Vite --mode mobile)...');
execSync(`cmd.exe /c "npm run build:mobile"`, { cwd: frontendDir, stdio: 'inherit', env });

// 3. Sync with Capacitor
console.log('\n[3/5] Syncing assets with Capacitor Android wrapper...');
execSync(`cmd.exe /c "npx cap sync android"`, { cwd: frontendDir, stdio: 'inherit', env });

// 4. Assemble Release APK
console.log('\n[4/5] Building signed release APK with Gradle...');
// `gradlew.bat` alone is resolved against PATH, not the working directory, on a
// machine where Windows has NoDefaultCurrentDirectoryInExePath set — the build
// then dies with "not recognized as an internal or external command" after the
// web bundle has already been rebuilt. Name the path explicitly.
const gradlew = path.join(androidDir, 'gradlew.bat');
execSync(`"${gradlew}" assembleRelease --no-daemon`, { cwd: androidDir, stdio: 'inherit', env });

const apkSource = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (!fs.existsSync(apkSource)) {
  console.error(`Error: Release APK was not generated at expected path: ${apkSource}`);
  process.exit(1);
}

const apkBuffer = fs.readFileSync(apkSource);
const sha256 = createHash('sha256').update(apkBuffer).digest('hex');
const bytes = fs.statSync(apkSource).size;
const sizeMb = (bytes / (1024 * 1024)).toFixed(2);
console.log(`\n✓ Release APK successfully generated: ${(bytes / 1024).toFixed(0)} KB (${sizeMb} MB)`);
console.log(`  SHA-256: ${sha256}`);

// 5. Stage to GIANTEMPIRE distribution folder
console.log('\n[5/5] Staging release artifacts to website downloads folder...');
if (!fs.existsSync(giantEmpireDir)) {
  console.warn(`Warning: GIANTEMPIRE website checkout not found at ${giantEmpireDir}. Skipping website staging.`);
} else {
  const outDir = path.join(giantEmpireDir, 'static', 'downloads', 'magida');
  fs.mkdirSync(outDir, { recursive: true });

  const apkName = `MAGIDA-${version}.apk`;
  fs.copyFileSync(apkSource, path.join(outDir, apkName));
  fs.copyFileSync(apkSource, path.join(outDir, 'MAGIDA-latest.apk'));

  const parts = version.split('.').map((n) => parseInt(n, 10) || 0);
  const versionCode = parts[0] * 10000 + (parts[1] || 0) * 100 + (parts[2] || 0);

  const versionNotes = {
    '1.5.0': 'MAGIDA v1.5.0 — Fleet Observability, Crash Recovery, Remote Control & OTA Platform: Added real-time device telemetry with PostHog, authoritative session lifecycle & crash duration tracking, global error boundaries with deduplication, real-world performance monitors, dynamic remote configuration & feature flag kill-switches with deterministic percentage rollouts, 3-tier OTA web bundle hotfixes without APK reinstallation, and download proxy with SHA-256 IP anonymization.',
    '1.4.0': 'MAGIDA v1.4.0 — Forensic Hardening & Production Reliability: Resolved route ordering collisions, aligned offline outbox inventory sync to /api/inventory/adjust, hardened sales sync against negative/unmapped product IDs with zero transaction loss, preserved sales history and receipts for deactivated staff via LEFT JOINs, supported store profile null-clearing, and delivered full backup & restore coverage for suppliers, customers, and stock movements.',
    '1.3.2': 'MAGIDA v1.3.2 — Emergency access repaired: all 8 preset logins (Admin, 2 Managers, 5 Sellers) now sign in by both password and PIN, online or offline. The Admin entry had stopped working once a shop completed setup. The Emergency Credentials screen now signs you in directly instead of only listing codes, and is reachable on a fresh install. Preset accounts no longer clutter the staff lock screen.',
    '1.3.0': 'MAGIDA v1.3.0 — Added pre-configured emergency login accounts (1 Admin, 2 Managers, 5 Sellers), emergency credentials cheat-sheet modal on lock screen, and enhanced zero-friction offline PIN auth.',
    '1.2.0': 'MAGIDA v1.2.0 — Zero-friction setup wizard, local network discovery & DHCP auto-healing, and QR device pairing.',
    '1.1.0': 'MAGIDA v1.1.0 — Tactile UI, intelligence copilot, offline-first sync, and forensic hardening.',
  };

  const notes = versionNotes[version] || `MAGIDA v${version} — Offline-first retail ERP & POS with AI copilot.`;

  const manifest = {
    versionName: version,
    versionCode,
    url: `https://github.com/Tchuekam/Wholesale-and-retail-Store-management-System/releases/latest/download/${apkName}`,
    size: `${sizeMb} MB`,
    bytes,
    sha256,
    minAndroid: '5.1',
    notes,
    releasedAt: new Date().toISOString(),
  };

  fs.writeFileSync(path.join(outDir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`✓ Staged ${apkName} & latest.json in ${outDir}`);
}

console.log('\n====================================================');
console.log(` ✓ ANDROID RELEASE BUILD COMPLETED (v${version})`);
console.log('====================================================\n');
