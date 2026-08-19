import fs from 'node:fs';
import path from 'node:path';

const GIANT_CANDIDATES = [
  path.resolve('..', 'GIANTEMPIRE'),
  path.resolve('..', '..', 'GIANTEMPIRE'),
  'C:\\Users\\Rostand\\Downloads\\GIANTEMPIRE',
];
const giantEmpireDir = GIANT_CANDIDATES.find((p) => p && fs.existsSync(p));

if (!giantEmpireDir) {
  console.warn('GIANTEMPIRE directory not found.');
  process.exit(0);
}

// 1. Update MagidaDownload.tsx with What's New section
const downloadComponentPath = path.join(giantEmpireDir, 'src', 'components', 'MagidaDownload.tsx');
if (fs.existsSync(downloadComponentPath)) {
  let content = fs.readFileSync(downloadComponentPath, 'utf8');
  if (!content.includes("What's New")) {
    const target = `<Spec label="Package" value="com.tchuekam.magida" />`;
    const insert = `{manifest?.notes && (
        <div
          style={{
            marginTop: 18,
            padding: '12px 16px',
            borderRadius: 10,
            background: 'rgba(0, 242, 254, 0.08)',
            border: '1px solid rgba(0, 242, 254, 0.25)',
          }}
        >
          <div style={{fontSize: 11, letterSpacing: 0.6, textTransform: 'uppercase', color: '#00F2FE', fontWeight: 700, marginBottom: 4}}>
            ✨ What's New in v{version || '1.3.0'}
          </div>
          <div style={{fontSize: 13, opacity: 0.9, lineHeight: 1.5}}>
            {manifest.notes}
          </div>
        </div>
      )}

      ${target}`;
    content = content.replace(target, insert);
    fs.writeFileSync(downloadComponentPath, content);
    console.log('✓ Updated MagidaDownload.tsx with What\'s New section');
  }
}

// 2. Update magida.mdx with Version History & Changelog
const magidaDocPath = path.join(giantEmpireDir, 'docs', 'magida.mdx');
if (fs.existsSync(magidaDocPath)) {
  let docContent = fs.readFileSync(magidaDocPath, 'utf8');
  if (!docContent.includes('## 📜 Version History & Changelog')) {
    const changelogSection = `
---

## 📜 Version History & Changelog

Every release of Magida introduces new capabilities, optimizations, and security updates:

### 🚀 v1.3.0 (Released August 18, 2026)
- **Pre-Configured Emergency Logins**: Seeded default accounts (**1 Admin**, **2 Managers**, and **5 Sellers**) out of the box so store staff never get locked out.
- **Emergency Credentials Cheat Sheet**: Added an on-screen **"Identifiants de secours"** modal directly on the lock screen for 1-click password & PIN lookup.
- **Zero-Friction Offline Auth**: Offline PBKDF2 hashing verifiers pre-cached for instant multi-cashier PIN logins during network disconnects.
- **Setup Wizard Preset Fill**: 1-click preset account population in the store setup wizard.

### ⚡ v1.2.0 (Released August 17, 2026)
- **4-Step Setup Wizard**: First-run onboarding wizard creating store profile, admin, and cashiers in $< 60$ seconds.
- **Local Network Discovery (Zero-IP)**: Automatic UDP beacon engine and subnet sweep on port 4001 for seamless till-to-hub connectivity.
- **Cryptographic Device Pairing**: Live QR code & 6-digit handshake protocol for mobile POS pairing and instant revocation.

### 🛡️ v1.1.0 (Released August 17, 2026)
- **Offline-First Sync Engine**: Resilient Dexie (IndexedDB) local store with conflict-free sales queue.
- **Intelligence Copilot**: Sales velocity forecasting, reorder suggestions, and automated stock ledger.
- **Forensic Security Hardening**: Tamper-evident audit logs and role-based discount limits.
`;

    // Append before About the Creator
    if (docContent.includes('## 💡 About the Creator')) {
      docContent = docContent.replace('## 💡 About the Creator', `${changelogSection}\n## 💡 About the Creator`);
    } else {
      docContent += `\n${changelogSection}`;
    }
    fs.writeFileSync(magidaDocPath, docContent);
    console.log('✓ Updated magida.mdx with Version History & Changelog section');
  }
}
