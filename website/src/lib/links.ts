/**
 * Central verified URL registry for MAGIDA's web app, setup wizard,
 * Android APK distribution, and GianTech Empire corporate portal.
 * Override VITE_APP_URL in website/.env when pointing to a custom hub domain.
 */
const APP_BASE =
  (import.meta.env.VITE_APP_URL as string | undefined)?.replace(/\/+$/, '') ||
  'https://magida-production.up.railway.app';

export const MAGIDA_LINKS = {
  appBase: APP_BASE,
  welcome: `${APP_BASE}/welcome`,
  setup: `${APP_BASE}/setup`,
  login: `${APP_BASE}/login`,
  download: `${APP_BASE}/download`,
  apkDirect: `${APP_BASE}/downloads/MAGIDA-latest.apk`,
  companySite: 'https://tchuekam.com',
  githubRepo: 'https://github.com/Tchuekam/Wholesale-and-retail-Store-management-System',
} as const;
