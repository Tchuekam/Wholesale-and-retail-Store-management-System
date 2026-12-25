import React, { useEffect, useState } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { applyUpdate, checkForUpdate, dismissUpdate, type UpdateInfo } from '../lib/appUpdate';
import { useT } from '../lib/i18n';

/**
 * Offers a newer MAGIDA when one has been published (waiting PWA build or Android APK).
 *
 * Deliberately a strip at the bottom rather than a modal: a seller with a
 * customer waiting must never have to dismiss a dialog before they can take
 * money. It can be ignored indefinitely and closed for good.
 */
export function UpdateBanner() {
  const t = useT();
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [swReady, setSwReady] = useState<boolean>(() => Boolean((window as any).__magidaSwUpdateReady));
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const onSwReady = () => {
      setSwReady(true);
      checkForUpdate(true)
        .then((found) => {
          if (!cancelled && found) setUpdate(found);
        })
        .catch(() => {});
    };
    window.addEventListener('magida:sw-update-ready', onSwReady);

    // Let the app finish booting and the first sync settle before touching the
    // network for something this optional.
    const timer = setTimeout(() => {
      checkForUpdate()
        .then((found) => {
          if (!cancelled && found) setUpdate(found);
        })
        .catch(() => {
          /* checkForUpdate never rejects, but never break the till if it does */
        });
    }, 15000);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener('magida:sw-update-ready', onSwReady);
    };
  }, []);

  async function handleApply(target: UpdateInfo | null) {
    if (applying) return;
    setApplying(true);
    try {
      await applyUpdate(target);
    } finally {
      setApplying(false);
    }
  }

  if (swReady || update?.isWeb) {
    const versionLabel = update?.commit
      ? `${update.version} (#${update.commit})`
      : update?.version || '';
    const dismissKey = update?.commit ? `${update.version}#${update.commit}` : update?.version || '';

    return (
      <div
        className="fixed inset-x-0 bottom-0 z-50 pb-safe px-3 pb-3 pointer-events-none"
        role="status"
        aria-live="polite"
      >
        <div className="pointer-events-auto mx-auto max-w-md rounded-2xl bg-ink text-white shadow-lg px-4 py-3 flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold truncate">
              {versionLabel ? t('update.available', { version: versionLabel }) : t('update.ready', { version: '' }).trim()}
            </p>
            <p className="text-xs text-white/70 truncate">{t('update.webHint')}</p>
          </div>
          <button
            onClick={() => handleApply(update)}
            disabled={applying}
            className="flex items-center gap-1.5 rounded-full bg-white text-ink px-3 py-2 text-xs font-bold min-h-[44px] whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw size={14} className={applying ? 'animate-spin' : ''} />
            {applying ? t('update.updating') : t('update.download')}
          </button>
          <button
            onClick={() => {
              if (dismissKey) dismissUpdate(dismissKey);
              setSwReady(false);
              setUpdate(null);
            }}
            className="text-white/60 min-h-[44px] min-w-[44px] flex items-center justify-center"
            aria-label={t('update.dismiss')}
          >
            <X size={18} />
          </button>
        </div>
      </div>
    );
  }

  if (!update) return null;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-50 pb-safe px-3 pb-3 pointer-events-none"
      role="status"
      aria-live="polite"
    >
      <div className="pointer-events-auto mx-auto max-w-md rounded-2xl bg-ink text-white shadow-lg px-4 py-3 flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold truncate">
            {t('update.available', { version: update.version })}
          </p>
          <p className="text-xs text-white/70 truncate">{update.notes || t('update.hint')}</p>
        </div>

        <button
          onClick={() => handleApply(update)}
          disabled={applying}
          className="flex items-center gap-1.5 rounded-full bg-white text-ink px-3 py-2 text-xs font-bold min-h-[44px] whitespace-nowrap disabled:opacity-60"
        >
          <Download size={14} />
          {t('update.download')}
        </button>

        <button
          onClick={() => {
            dismissUpdate(update.version);
            setUpdate(null);
          }}
          className="text-white/60 min-h-[44px] min-w-[44px] flex items-center justify-center"
          aria-label={t('update.dismiss')}
        >
          <X size={18} />
        </button>
      </div>
    </div>
  );
}
