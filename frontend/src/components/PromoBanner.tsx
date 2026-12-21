import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, X, Megaphone } from 'lucide-react';
import { useT } from '../lib/i18n';
import {
  getActiveBroadcasts,
  recordBroadcastImpression,
  recordBroadcastClick,
  dismissBroadcast,
  broadcastTarget,
  isDefaultBroadcastBadge,
} from '../lib/broadcasts';
import type { CachedBroadcast } from '../db/dexie';

export function PromoBanner() {
  const t = useT();
  const navigate = useNavigate();
  const [broadcast, setBroadcast] = useState<CachedBroadcast | null>(null);

  useEffect(() => {
    async function load() {
      const active = await getActiveBroadcasts('banner');
      if (active.length > 0) {
        setBroadcast(active[0]);
        recordBroadcastImpression(active[0]);
      }
    }
    load();
  }, []);

  if (!broadcast) return null;

  function handleDismiss() {
    if (!broadcast) return;
    dismissBroadcast(broadcast.id);
    setBroadcast(null);
  }

  const target = broadcastTarget(broadcast.cta_url);

  function handleClick() {
    if (!broadcast || !target) return;
    recordBroadcastClick(broadcast);
    if (target.kind === 'external') window.open(target.href, '_blank', 'noopener,noreferrer');
    else navigate(target.href);
  }

  return (
    <div className="relative overflow-hidden rounded-2xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200/70 dark:border-amber-800/40 p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0 mt-0.5">
            <Megaphone size={18} strokeWidth={2.2} />
          </div>

          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <span className="badge-warning shrink-0">
                {isDefaultBroadcastBadge(broadcast.badge) ? t('promo.defaultBadge') : broadcast.badge}
              </span>
              <h3 className="font-display font-bold text-sm sm:text-base text-ink-900 dark:text-ink-50 truncate">
                {broadcast.title}
              </h3>
            </div>

            <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed max-w-2xl">
              {broadcast.message}
            </p>

            {broadcast.cta_label && target && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleClick}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-xs font-semibold hover:bg-black dark:hover:bg-white transition active:scale-95 shadow-sm"
                >
                  <span>{broadcast.cta_label}</span>
                  <ArrowRight size={13} strokeWidth={2.2} />
                </button>
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          className="w-7 h-7 rounded-full bg-stone-200/60 dark:bg-stone-800 text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 flex items-center justify-center shrink-0 transition active:scale-90"
          title={t('common.dismiss')}
          aria-label={t('promo.dismiss')}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
