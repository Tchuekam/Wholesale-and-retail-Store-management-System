import React, { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import { checkForUpdate, dismissUpdate, openDownload, type UpdateInfo } from '../lib/appUpdate';
import { useT } from '../lib/i18n';

/**
 * Offers a newer MAGIDA when one has been published.
 *
 * Deliberately a strip at the bottom rather than a modal: a seller with a
 * customer waiting must never have to dismiss a dialog before they can take
 * money. It can be ignored indefinitely and closed for good.
 */
export function UpdateBanner() {
  const t = useT();
  const [update, setUpdate] = useState<UpdateInfo | null>(null);

  useEffect(() => {
    let cancelled = false;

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
    };
  }, []);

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
