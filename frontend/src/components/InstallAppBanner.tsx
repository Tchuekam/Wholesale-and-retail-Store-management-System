import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Download, Smartphone, X } from 'lucide-react';
import {
  dismissInstallBanner,
  getPwaInstallState,
  isInstallBannerDismissed,
  promptPwaInstall,
  subscribePwaInstall,
  type PwaInstallState,
} from '../lib/pwaInstall';
import { useT } from '../lib/i18n';

/**
 * Floating install strip for web visitors only.
 * Automatically hidden when running inside the installed PWA or Android APK,
 * and hidden on `/download` where the full install screen is already shown.
 */
export function InstallAppBanner() {
  const t = useT();
  const location = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState<PwaInstallState>(() => getPwaInstallState());
  const [dismissed, setDismissed] = useState<boolean>(() => isInstallBannerDismissed());

  useEffect(() => subscribePwaInstall(setState), []);

  // Only show in browser mode when the browser offers native install or on mobile web
  const shouldOffer =
    !state.installed &&
    !state.justInstalled &&
    !dismissed &&
    location.pathname !== '/download' &&
    (state.canPrompt || state.platform === 'android' || state.platform === 'ios');

  if (!shouldOffer) return null;

  async function handleAction() {
    if (state.canPrompt) {
      const outcome = await promptPwaInstall();
      if (outcome === 'accepted') return;
    }
    navigate('/download');
  }

  function handleDismiss() {
    dismissInstallBanner();
    setDismissed(true);
  }

  const hasBottomNav = location.pathname.startsWith('/admin') || location.pathname.startsWith('/pos');
  // On a phone the till's floating cart bar, the only way into checkout, sits
  // exactly where this banner would. Never cover it mid-sale; the banner still
  // shows on the till's other tabs and on wider screens, where the cart is docked.
  const onPhoneTill = location.pathname === '/pos' || location.pathname === '/pos/';

  return (
    <div
      className={`fixed inset-x-0 ${hasBottomNav ? 'bottom-24 md:bottom-3' : 'bottom-3'} ${onPhoneTill ? 'hidden md:block' : ''} z-40 px-3 pb-safe pointer-events-none`}
      role="region"
      aria-label={t('download.bannerTitle')}
    >
      <div className="pointer-events-auto mx-auto max-w-md rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-xl border border-white/10 dark:border-stone-300 px-3.5 py-2.5 flex items-center gap-3">
        <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-400 dark:text-emerald-700 flex items-center justify-center shrink-0">
          <Smartphone size={18} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold truncate">{t('download.bannerTitle')}</p>
          <p className="text-[11px] opacity-75 truncate">{t('download.bannerDesc')}</p>
        </div>
        <button
          type="button"
          onClick={handleAction}
          className="px-3 py-1.5 rounded-full bg-emerald-500 hover:bg-emerald-400 text-stone-950 font-bold text-xs flex items-center gap-1 shrink-0 transition"
        >
          <Download size={13} />
          <span>{t('download.installWebApp')}</span>
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={t('common.close')}
          className="p-1 opacity-60 hover:opacity-100 shrink-0"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}

/** Subtle link shown on entry screens when opened in a regular web browser. */
export function InstallAppLink() {
  const t = useT();
  const navigate = useNavigate();
  const [state, setState] = useState<PwaInstallState>(() => getPwaInstallState());

  useEffect(() => subscribePwaInstall(setState), []);

  if (state.installed) return null;

  return (
    <button
      type="button"
      onClick={() => navigate('/download')}
      className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline py-1"
      data-testid="open-download-page"
    >
      <Download size={13} />
      <span>{t('download.linkLabel')}</span>
    </button>
  );
}
