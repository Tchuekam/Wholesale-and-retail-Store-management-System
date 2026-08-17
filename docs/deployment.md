# MAGIDA Deployment & Continuous Delivery Architecture

This document defines the production deployment, versioning, release automation, and update distribution architecture for MAGIDA.

---

## 1. System Overview & Architecture

```text
Developer Machine / Git
        │
        ├── 1. Frontend Build (Vite + React + PWA) ───► Netlify (magida-pos.netlify.app)
        │
        ├── 2. Android Build (Capacitor + Gradle)  ───► APK Staging (GIANTEMPIRE)
        │                                                   │
        │                                                   └──► Netlify (tchuekam.com/downloads/magida)
        │
        └── 3. Backend Hub (Node.js + PostgreSQL)  ───► Store Hub Server (:4000)
```

---

## 2. Release Channels & Versioning Strategy

### Single Source of Truth: `frontend/package.json`
Every release version is defined once in `frontend/package.json`:
- `version`: SemVer string (e.g. `1.1.0`)
- `versionCode`: Monotonically derived integer:
  $$\text{versionCode} = \text{Major} \times 10000 + \text{Minor} \times 100 + \text{Patch}$$
  Example: `1.1.0` $\rightarrow$ `10100`.

### Automated Version Synchronization
Running `node frontend/scripts/sync-version.mjs` guarantees that `android/app/build.gradle` always matches `package.json`.

---

## 3. Endpoints & Observability

All services expose standardized diagnostics:

| Endpoint | Method | Purpose | Response Sample |
| :--- | :--- | :--- | :--- |
| `/api/health` | `GET` | System & DB Liveness Check | `{"ok": true, "version": "1.1.0", "commit": "0d3c952", "database": {"status": "connected", "latencyMs": 2}}` |
| `/api/version` | `GET` | Environment & Commit Audit | `{"app": "magida", "version": "1.1.0", "versionCode": 10100, "commit": "0d3c952", "buildTime": "..."}` |
| `/api/mobile/version` | `GET` | Client In-App Update Poll | `{"latestVersion": "1.1.0", "latestVersionCode": 10100, "downloadUrl": "https://tchuekam.com/downloads/magida/MAGIDA-1.1.0.apk"}` |

### HTTP Headers
Every API response automatically includes:
- `X-App-Version`: Current running application version
- `X-Commit-Sha`: Git commit identifier

---

## 4. Mobile Update & Distribution Flow

```mermaid
sequenceDiagram
    autonumber
    participant App as MAGIDA Android App
    participant Web as tchuekam.com (Downloads Portal)
    participant API as Store Hub Backend API

    App->>Web: GET /downloads/magida/latest.json
    alt Web reachable
        Web-->>App: { versionName: "1.1.0", versionCode: 10100, url: "..." }
    else Web offline / LAN-only
        App->>API: GET /api/mobile/version
        API-->>App: { latestVersion: "1.1.0", latestVersionCode: 10100 }
    end

    App->>App: compareVersions(latest, installed)
    opt Newer version detected
        App->>App: Show non-intrusive Update Banner / Sidebar indicator
        User->>App: Clicks "Update"
        App->>Web: Opens APK download via Android System Intent
    end
```

---

## 5. How to Ship a New Release (1-Command Continuous Delivery)

To ship a complete release across Web, Android, and the Downloads Portal:

```bash
# 1. (Optional) Bump version in frontend/package.json if needed
# 2. Run the unified release command:
node scripts/release-all.mjs
```

This single command automatically:
1. Validates TypeScript and builds the production web bundle.
2. Deploys the Web POS to Netlify (`magida-pos.netlify.app`).
3. Compiles the mobile bundle, synchronizes Capacitor, and builds the signed release APK with Gradle.
4. Calculates the SHA-256 checksum and generates `latest.json`.
5. Stages `MAGIDA-<version>.apk` and `MAGIDA-latest.apk` to `GIANTEMPIRE`.
6. Builds and deploys `GIANTEMPIRE` to Netlify (`tchuekam.com`).
7. Runs live automated verification checks against all production URLs.

---

## 6. Individual Deployment Commands

### Web App Only
```bash
node scripts/deploy-netlify.mjs --pos
```

### Android APK Build Only
```bash
node scripts/build-android.mjs
```

### Downloads Portal Only
```bash
node scripts/deploy-netlify.mjs --portal
```

### Local Store Hub Server
```cmd
start-magida-hub.cmd
```

---

## 7. Environment Variables

### Backend (`backend/.env`)
- `PORT`: HTTP listen port (default: `4000`)
- `DATABASE_URL`: PostgreSQL connection string (`postgresql://user:pass@host:port/dbname`)
- `JWT_SECRET`: Secret token signing key
- `REPORT_TZ`: Trading day timezone (e.g. `Africa/Douala`)
- `GEMINI_API_KEYS`: Comma-separated Gemini API keys for AI Copilot auto-fallback
- `GROQ_API_KEYS`: Comma-separated Groq API keys for Tier 2 fallback

### Frontend
- Production web uses relative `/api` (same origin) or LAN subnet discovery.
- Android app prompts for Hub IP address or connects to configured cloud URL.

---

## 8. Rollback Strategy

1. **Web Rollback (Netlify)**:
   - Go to Netlify Dashboard $\rightarrow$ Deploys $\rightarrow$ Select previous known-good deploy ID $\rightarrow$ Click **Publish Deploy**.
   - Or deploy a previous Git commit:
     ```bash
     git checkout <previous-commit-sha>
     node scripts/deploy-netlify.mjs --pos
     ```

2. **Android Rollback**:
   - Rebuild the previous release with an incremented `versionCode` (Android will only upgrade to a higher `versionCode`):
     ```bash
     node scripts/build-android.mjs
     node scripts/deploy-netlify.mjs --portal
     ```
