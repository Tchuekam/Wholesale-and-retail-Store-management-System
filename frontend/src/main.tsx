import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { registerSW } from 'virtual:pwa-register';
import { preloadInitialLanguage } from './lib/i18n';

// Register the service worker without forcibly reloading an active till mid-checkout.
// When a new web build is ready, notify UpdateBanner & AdminLayout so the user updates when convenient.
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    (window as any).__magidaSwUpdateReady = true;
    (window as any).__magidaApplySwUpdate = () => updateSW(true);
    window.dispatchEvent(new CustomEvent('magida:sw-update-ready'));
  },
  onRegisteredSW(_swUrl, registration) {
    if (!registration) return;
    (window as any).__magidaSwReg = registration;
    if (registration.waiting) {
      (window as any).__magidaSwUpdateReady = true;
      window.dispatchEvent(new CustomEvent('magida:sw-update-ready'));
    }
    // Gently check for a fresh service worker when returning to the tab (throttled to 10 min)
    let lastSwCheck = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      if (Date.now() - lastSwCheck < 10 * 60 * 1000) return;
      lastSwCheck = Date.now();
      registration.update().catch(() => {});
    });
  },
});
(window as any).__magidaApplySwUpdate = () => updateSW(true);

// A tab still running the previous build can ask for a page chunk that the
// new deployment has replaced. Reload once to pick up the new build instead of
// showing the error screen. Skipped offline (a reload would only show the
// browser's offline page) and if a reload already happened moments ago.
const CHUNK_RELOAD_KEY = 'magida_chunk_reload_at';
window.addEventListener('vite:preloadError', (event) => {
  if (!navigator.onLine) return;
  const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
  if (Date.now() - last < 10_000) return;
  sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

preloadInitialLanguage().then(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
});
