import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

// package.json is the single place a release number is written down. The Android
// versionName/versionCode are derived from it by scripts/sync-version.mjs, and
// the running app compares this against the manifest on tchuekam.com.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

const envCommit = (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.GIT_COMMIT || '').trim();
let commitSha = '';
if (envCommit && envCommit !== 'unknown' && envCommit !== 'latest') {
  commitSha = envCommit.slice(0, 7);
} else {
  try {
    commitSha = execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().slice(0, 7);
  } catch {
    commitSha = 'prod';
  }
}
const buildTime = new Date().toISOString();

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __COMMIT_HASH__: JSON.stringify(commitSha),
    __BUILD_TIME__: JSON.stringify(buildTime),
  },
  plugins: [
    react(),
    VitePWA({
      // Prompt rather than auto-reload so an active POS checkout is never interrupted
      // mid-transaction by a background deployment.
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        id: '/',
        name: 'MAGIDA',
        short_name: 'MAGIDA',
        description: 'MAGIDA — offline-first supermarket management & point of sale',
        theme_color: '#1B4332',
        background_color: '#FAF9F6',
        display: 'standalone',
        display_override: ['standalone', 'minimal-ui'],
        orientation: 'portrait-primary',
        start_url: '/',
        scope: '/',
        categories: ['business', 'productivity', 'shopping'],
        icons: [
          { src: '/pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512.png', sizes: '512x512', type: 'image/png' },
          // Android crops icons to its own shape; the maskable variant carries
          // enough padding that the mark survives the crop.
          { src: '/pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [
          { name: 'New sale', short_name: 'Sell', url: '/pos' },
          { name: 'My sales', short_name: 'Sales', url: '/pos/my-sales' },
        ],
      },
      workbox: {
        // App shell + static assets, so a cold start with no connection still boots.
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        navigateFallback: '/index.html',
        // Never intercept API calls, command center, or direct APK/manifest downloads with the SPA shell.
        navigateFallbackDenylist: [/^\/api\//, /^\/downloads\//, /^\/command-center(?:\/|$)/],
        // A large product catalog can push the bundle past the default 2 MB cap.
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        runtimeCaching: [
          {
            // Never serve a stale API response. All offline behaviour is explicit,
            // via Dexie and sync.ts — a cached /api reply would silently lie about
            // stock levels.
            urlPattern: /\/api\//,
            handler: 'NetworkOnly',
          },
          {
            // Direct Android APK downloads and release manifests must bypass SW caching.
            urlPattern: /\/downloads\//,
            handler: 'NetworkOnly',
          },
          {
            // Super-admin Command Center is served as its own app and must never be cached by the POS SW.
            urlPattern: /\/command-center(?:\/|$)/,
            handler: 'NetworkOnly',
          },
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\//,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts',
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Cache MediaPipe neural vision models & WASM runtime forever after first load so
            // on-device AI product detection/recognition works 100% offline.
            urlPattern: /^https:\/\/(storage\.googleapis\.com\/mediapipe-models|cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision)/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'magida-vision-models',
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('react-router') || id.includes('react-dom') || id.includes('/react/')) {
            return 'vendor-react';
          }
          if (id.includes('dexie')) return 'vendor-dexie';
          if (id.includes('qrcode.react') || id.includes('jsqr')) return 'vendor-qr';
          if (id.includes('@mediapipe/tasks-vision')) return 'vendor-vision';
          if (id.includes('lucide-react')) return 'vendor-icons';
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    // Bind on all interfaces so the POS can be opened from a phone on the same
    // wifi network, not just localhost — dev-only, does not affect the build.
    host: true,
  },
});
