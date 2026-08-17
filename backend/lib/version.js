const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

let cachedCommit = null;

function getCommitSha() {
  if (cachedCommit) return cachedCommit;
  if (process.env.GIT_COMMIT) {
    cachedCommit = process.env.GIT_COMMIT.trim();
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
  try {
    const pkgPath = path.resolve(__dirname, '../../frontend/package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      return pkg.version || '1.1.0';
    }
  } catch {
    // fallback
  }
  return '1.1.0';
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
