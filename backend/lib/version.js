const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

let cachedCommit = null;

function getCommitSha() {
  if (cachedCommit) return cachedCommit;
  const envSha = (process.env.GIT_COMMIT || process.env.RAILWAY_GIT_COMMIT_SHA || '').trim();
  if (envSha) {
    cachedCommit = envSha.slice(0, 12);
    return cachedCommit;
  }
  try {
    const gitDir = path.resolve(__dirname, '../../.git');
    if (fs.existsSync(gitDir)) {
      cachedCommit = execSync('git rev-parse --short HEAD', {
        cwd: path.resolve(__dirname, '../..'),
        stdio: ['ignore', 'pipe', 'ignore'],
      }).toString().trim();
      return cachedCommit;
    }
  } catch {
    // Git not available or not a git repo
  }
  cachedCommit = 'unknown';
  return cachedCommit;
}

function getAppVersion() {
  const candidates = [
    path.resolve(__dirname, '../../frontend/package.json'),
    path.resolve(__dirname, '../package.json'),
  ];
  for (const pkgPath of candidates) {
    try {
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg.version) return pkg.version;
      }
    } catch {
      // try next candidate
    }
  }
  return '1.6.0';
}

function getVersionCode(versionStr) {
  const parts = String(versionStr || '1.1.0').split('.').map((n) => parseInt(n, 10) || 0);
  const [major = 1, minor = 1, patch = 0] = parts;
  return major * 10000 + minor * 100 + patch;
}

const BUILD_TIME = new Date().toISOString();

module.exports = {
  getCommitSha,
  getAppVersion,
  getVersionCode,
  BUILD_TIME,
};
