import React, { useEffect, useState } from 'react';
import { Sparkles, ArrowRight, X, Megaphone } from 'lucide-react';
import {
  getActiveBroadcasts,
  recordBroadcastImpression,
  recordBroadcastClick,
  dismissBroadcast,
} from '../lib/broadcasts';
import type { CachedBroadcast } from '../db/dexie';

export function PromoBanner() {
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

  function handleClick() {
    if (!broadcast) return;
    recordBroadcastClick(broadcast);
    if (broadcast.cta_url) {
      if (broadcast.cta_url.startsWith('http')) {
        window.open(broadcast.cta_url, '_blank', 'noopener,noreferrer');
      } else {
        window.location.href = broadcast.cta_url;
      }
    }
  }

  return (
    <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-amber-500/10 via-amber-400/5 to-transparent border border-amber-300/40 dark:border-amber-700/40 p-4 sm:p-5 transition animate-fade-in">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-sm mt-0.5">
            <Megaphone size={18} strokeWidth={2.2} />
          </div>

          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border border-amber-300/60 dark:border-amber-700/50">
                <Sparkles size={10} /> {broadcast.badge || 'Offer'}
              </span>
              <h3 className="font-display font-bold text-sm sm:text-base text-ink-900 dark:text-ink-50 truncate">
                {broadcast.title}
              </h3>
            </div>

            <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed max-w-2xl">
              {broadcast.message}
            </p>

            {broadcast.cta_label && (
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
          title="Dismiss"
          aria-label="Dismiss announcement"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
