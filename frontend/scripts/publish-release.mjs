/**
 * Stages a built APK for publication on tchuekam.com.
 *
 *   node scripts/publish-release.mjs [--site <path to GIANTEMPIRE>] [--notes "..."]
 *
 * Copies the signed APK into the website's static folder and writes the manifest
 * the installed apps poll. Nothing is deployed here — this only prepares the
 * files, so the release is still an ordinary commit you can read before it goes
 * out.
 *
 * The manifest is written LAST and only after the APK is in place. Publishing a
 * version number that points at a file which is not there yet would put every
 * shop's app into a download loop against a 404.
 */

import { readFileSync, writeFileSync, copyFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const GIANT_CANDIDATES = [
  process.env.GIANTEMPIRE_DIR,
  arg('site', null),
  join(root, '..', '..', 'GIANTEMPIRE'),
  join(root, '..', 'GIANTEMPIRE'),
  'C:\\Users\\Rostand\\Downloads\\GIANTEMPIRE',
];
const sitePath = GIANT_CANDIDATES.find((p) => p && existsSync(p));
const notes = arg('notes', '');

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = pkg.version;

const apkSource = join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (!existsSync(apkSource)) {
  console.error(`No built APK at ${apkSource}\nRun "npm run apk" first.`);
  process.exit(1);
}

if (!sitePath || !existsSync(sitePath)) {
  console.error(`Website checkout not found${sitePath ? ` at ${sitePath}` : ''}\nPass --site <path> or set GIANTEMPIRE_DIR.`);
  process.exit(1);
}

// Under static/downloads/, where the desktop installers already live, rather
// than static/magida/ — the website renders its docs page for /magida as
// magida.html, so a static/magida/ directory would sit beside a page of the
// same name and leave two plausible meanings for one URL.
const outDir = join(sitePath, 'static', 'downloads', 'magida');
mkdirSync(outDir, { recursive: true });

// Versioned filename, so an older manifest cached on a phone still resolves to
// the exact build it was promised rather than silently to a newer one.
const apkName = `MAGIDA-${version}.apk`;
copyFileSync(apkSource, join(outDir, apkName));
// Stable alias for the download page, which always offers the newest.
copyFileSync(apkSource, join(outDir, 'MAGIDA-latest.apk'));

const bytes = statSync(apkSource).size;
const size = `${(bytes / (1024 * 1024)).toFixed(2)} MB`;

// Published so anyone can verify the download is the file that was built here.
// An APK installed from outside the Play Store has no other provenance.
const sha256 = createHash('sha256').update(readFileSync(apkSource)).digest('hex');

const manifest = {
  versionName: version,
  url: `https://tchuekam.com/downloads/magida/${apkName}`,
  size,
  bytes,
  sha256,
  minAndroid: '5.1',
  notes,
  releasedAt: new Date().toISOString(),
};

writeFileSync(join(outDir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`Staged MAGIDA ${version} (${size}) in ${outDir}`);
console.log('  ' + apkName);
console.log('  MAGIDA-latest.apk');
console.log('  latest.json');
console.log('\nCommit and push the website repo to publish.');
