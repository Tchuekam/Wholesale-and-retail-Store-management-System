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

// 1. Update MagidaDownload.tsx with What's New section if not present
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
            ✨ What's New in v{manifest?.versionName || '1.4.0'}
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

// 2. Update magida.mdx with Complete Additive Version History & Changelog
const magidaDocPath = path.join(giantEmpireDir, 'docs', 'magida.mdx');
if (fs.existsSync(magidaDocPath)) {
  let docContent = fs.readFileSync(magidaDocPath, 'utf8');

  // Ensure Current release line matches v1.4.0
  docContent = docContent.replace(
    /\*\*Current release: v[0-9.]+\*\* — [^.]+\./,
    '**Current release: v1.4.0** — 25 August 2026.'
  );

  const fullChangelogSection = `## 📜 Version History & Changelog

Every release of Magida introduces new capabilities, optimizations, and security updates:

### 🛡️ v1.4.0 (Released August 25, 2026)
- **Route Ordering Isolation**: Explicit routes (\`/products/categories/all\` and \`/customers/campaigns/list\`) are declared ahead of generic parameter routes (\`/:id\`), eliminating 500 Postgres integer type conversion crashes.
- **Offline Outbox Inventory Alignment**: \`pushOutboxQueue()\` accurately points to \`/api/inventory/adjust\` with resolved product IDs so offline stock adjustments sync cleanly without stalls.
- **Sales Sync Foreign Key Resilience**: Sales sync validates product IDs against the store catalog. Unmapped or negative offline IDs insert \`product_id = null\` in \`sale_items\`, preventing FK violation \`23503\` rollbacks and ensuring zero transaction drops.
- **Sales History Retention for Deactivated Staff**: Queries use \`LEFT JOIN users\` so sales made by deactivated or deleted cashiers remain permanently accessible in history, dashboard analytics, and receipt lookups.
- **Store Profile Null-Clearing**: \`PUT /api/auth/store\` allows clearing optional store profile fields (\`phone\`, \`address\`, \`email\`, \`momo_number\`, \`om_number\`, \`logo_url\`) via conditional updates.
- **Full Backup & Disaster Recovery Coverage**: JSON export and atomic restore include \`suppliers\`, \`customers\` (with loyalty points/segments), and \`stock_movements\` with mapped relational IDs.

### 🔑 v1.3.2 (Released August 22, 2026)
- **Emergency access repaired**: all **8** preset logins (1 Admin, 2 Managers, 5 Sellers) now sign in by **both password and PIN**, online or offline. The Admin entry had silently stopped working on any shop that completed setup — the owner's account took over \`admin@store.com\` and replaced its credentials.
- **One-tap emergency sign-in**: the *Identifiants de secours* screen now signs you in directly, instead of only listing codes you had nowhere to type. Each account carries a **PIN** and a **Mot de passe** button.
- **Reachable on a fresh install**: the emergency button no longer hides on devices that have never loaded a staff list — the exact devices most likely to need it.
- **Cleaner lock screen**: preset accounts no longer appear as staff cards ahead of your real cashiers.
- **Self-healing**: a preset that was deleted, deactivated or altered is restored on Hub start, without ever overwriting a real account that uses the same address.

### 🛠️ v1.3.1 (Released August 20, 2026)
- **Critical crash fix**: resolved the \`Cannot read properties of null (reading 'filter')\` crash on fresh installs, and hardened every view against null/offline data.
- **Owner sign-in fix**: password-only owners are no longer wrongly asked for a PIN after onboarding.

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

  if (docContent.includes('## 📜 Version History & Changelog')) {
    // Replace the entire section up to ## 💡 About the Creator
    const parts = docContent.split('## 📜 Version History & Changelog');
    const afterPart = parts[1];
    const afterAbout = afterPart.includes('## 💡 About the Creator')
      ? '\n## 💡 About the Creator' + afterPart.split('## 💡 About the Creator')[1]
      : '';
    docContent = parts[0] + fullChangelogSection + afterAbout;
  } else if (docContent.includes('## 💡 About the Creator')) {
    docContent = docContent.replace('## 💡 About the Creator', `---\n\n${fullChangelogSection}\n## 💡 About the Creator`);
  } else {
    docContent += `\n---\n\n${fullChangelogSection}`;
  }

  fs.writeFileSync(magidaDocPath, docContent);
  console.log('✓ Successfully written full additive changelog (v1.4.0, v1.3.2, v1.3.1, v1.3.0, v1.2.0, v1.1.0) into magida.mdx');
}
