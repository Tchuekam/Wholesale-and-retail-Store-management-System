# MAGIDA Deployment & Continuous Delivery Architecture

This document defines the production deployment, versioning, release automation, and update distribution architecture for MAGIDA.

---

## 1. System Overview & Architecture

```text
Developer Machine / GitHub (main)
        │
        ├── 1. Full-Stack Cloud (Railway)          ───► Node.js Express Hub + Built Frontend/PWA + PostgreSQL
        │
        ├── 2. Android Build (Capacitor + Gradle)  ───► Signed APK (served via /downloads/MAGIDA-latest.apk)
        │
        └── 3. Local Store Hub (LAN Box / VPS)     ───► Node.js + PostgreSQL (:4000)
```

---

## 2. Release Channels & Versioning Strategy

### Single Source of Truth: `frontend/package.json`
Every release version is defined once across `frontend/package.json`, `backend/package.json`, `private-command-center/package.json`, and `frontend/android/app/build.gradle`:
- `version`: SemVer string (e.g. `1.5.0`)
- `versionCode`: Monotonically derived integer (`Major * 10000 + Minor * 100 + Patch`).

### Automated Version Synchronization
Running `node frontend/scripts/sync-version.mjs` guarantees that `android/app/build.gradle` always matches `package.json`.

---

## 3. Endpoints & Observability

| Endpoint | Method | Purpose | Response Sample |
| :--- | :--- | :--- | :--- |
| `/api/health` | `GET` | System & DB Liveness Check (Railway healthcheck) | `{"ok": true, "version": "1.5.0", "commit": "c5f4ae1", "database": {"status": "connected", "latencyMs": 2}}` |
| `/api/version` | `GET` | Environment & Commit Audit | `{"app": "magida", "version": "1.5.0", "versionCode": 10500, "commit": "c5f4ae1", "buildTime": "..."}` |
| `/api/mobile/version` | `GET` | Client In-App Update Poll | `{"latestVersion": "1.5.0", "latestVersionCode": 10500, "downloadUrl": "..."}` |
| `/downloads/MAGIDA-latest.apk` | `GET` | Direct Android APK Download | `302` redirect to signed APK or local binary |

---

## 4. Deploying Full-Stack MAGIDA to Railway

The repository includes root `Dockerfile`, `.dockerignore`, and `railway.json`:
1. Stage 1 builds `frontend/dist` (`npm run build:prod` with PWA `sw.js` + `manifest.webmanifest`).
2. Stage 2 installs production-only `backend` dependencies and runs `node server.js`, which auto-runs idempotent PostgreSQL migrations (`schema.sql` + database invariants) and serves both `/api/*` and the compiled SPA on `$PORT`.

### Railway Setup
```bash
railway login
railway init
railway add --database postgres
railway variables set NODE_ENV=production JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" REPORT_TZ=Africa/Douala
railway up
```

### Required Environment Variables on Railway
- `DATABASE_URL`: Automatically linked from Railway PostgreSQL service
- `JWT_SECRET`: 32+ character cryptographically random secret (required in `NODE_ENV=production`)
- `NODE_ENV`: `production`
- `REPORT_TZ`: Store trading timezone (e.g. `Africa/Douala`)
- `CORS_ORIGIN`: Optional comma-separated allowed origins for cross-origin apps
- `GEMINI_API_KEYS` / `GROQ_API_KEYS`: Optional AI Copilot keys (gracefully degrades to local rule engine when omitted)

---

## 5. Individual Commands

### Railway Deploy
```bash
railway up --detach
```

### Android APK Build
```bash
node scripts/build-android.mjs
```

### Local Store Hub Server (LAN)
```cmd
start-magida-hub.cmd
```

### Self-Hosted VPS Deploy
```bash
bash backend/deploy.sh
```
