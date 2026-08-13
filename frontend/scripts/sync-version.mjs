/**
 * Pushes the version in package.json out to the Android build.
 *
 *   node scripts/sync-version.mjs
 *
 * package.json is the only place a release number is written by hand. Android
 * needs two more — versionName, which people read, and versionCode, an integer
 * Android compares to decide whether an APK is an upgrade — and the app itself
 * needs a third to compare against the manifest on tchuekam.com. Three numbers
 * kept in step by hand is three chances to ship an "update" that Android
 * silently refuses to install because the code did not go up.
 *
 * versionCode is derived, never authored: 1.2.3 -> 10203. Monotonic as long as
 * minor and patch stay under 100, which is the same constraint semver users
 * already live with.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = String(pkg.version || '').trim();

const parts = version.split('.').map((n) => parseInt(n, 10));
if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
  console.error(`package.json version must be MAJOR.MINOR.PATCH, got "${version}"`);
  process.exit(1);
}
const [major, minor, patch] = parts;
if (minor > 99 || patch > 99) {
  console.error(`Minor and patch must stay under 100 for versionCode to stay ordered — got "${version}"`);
  process.exit(1);
}
const versionCode = major * 10000 + minor * 100 + patch;

const gradlePath = join(root, 'android', 'app', 'build.gradle');
const before = readFileSync(gradlePath, 'utf8');

const after = before
  .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\s+"[^"]*"/, `versionName "${version}"`);

if (!/versionCode\s+\d+/.test(after) || !/versionName\s+"[^"]*"/.test(after)) {
  console.error('Could not find versionCode/versionName in android/app/build.gradle');
  process.exit(1);
}

if (after === before) {
  console.log(`Android already at ${version} (versionCode ${versionCode})`);
} else {
  writeFileSync(gradlePath, after);
  console.log(`Android set to ${version} (versionCode ${versionCode})`);
}
