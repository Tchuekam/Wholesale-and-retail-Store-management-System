import React, { useEffect, useState } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { checkForUpdate, dismissUpdate, openDownload, type UpdateInfo } from '../lib/appUpdate';
import { useT } from '../lib/i18n';

/**
 * Offers a newer MAGIDA when one has been published (APK or waiting PWA build).
 *
 * Deliberately a strip at the bottom rather than a modal: a seller with a
 * customer waiting must never have to dismiss a dialog before they can take
 * money. It can be ignored indefinitely and closed for good.
 */
export function UpdateBanner() {
  const t = useT();
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [swReady, setSwReady] = useState<boolean>(() => Boolean((window as any).__magidaSwUpdateReady));

  useEffect(() => {
    let cancelled = false;

    const onSwReady = () => setSwReady(true);
    window.addEventListener('magida:sw-update-ready', onSwReady);

    // Let the app finish booting and the first sync settle before touching the
    // network for something this optional.
    const timer = setTimeout(() => {
      checkForUpdate()
        .then((found) => {
          if (!cancelled) setUpdate(found);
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

  if (swReady) {
    return (
      <div
        className="fixed inset-x-0 bottom-0 z-50 pb-safe px-3 pb-3 pointer-events-none"
        role="status"
        aria-live="polite"
      >
        <div className="pointer-events-auto mx-auto max-w-md rounded-2xl bg-ink text-white shadow-lg px-4 py-3 flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold truncate">{t('update.available', { version: 'new' })}</p>
            <p className="text-xs text-white/70 truncate">{t('update.hint')}</p>
          </div>
          <button
            onClick={() => {
              const apply = (window as any).__magidaApplySwUpdate;
              if (typeof apply === 'function') apply();
              else window.location.reload();
            }}
            className="flex items-center gap-1.5 rounded-full bg-white text-ink px-3 py-2 text-xs font-bold min-h-[44px] whitespace-nowrap"
          >
            <RefreshCw size={14} />
            {t('common.refresh')}
          </button>
          <button
            onClick={() => setSwReady(false)}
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
          onClick={() => openDownload(update.url)}
          className="flex items-center gap-1.5 rounded-full bg-white text-ink px-3 py-2 text-xs font-bold min-h-[44px] whitespace-nowrap"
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
