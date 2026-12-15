import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Circle, Rocket, ArrowRight, X } from 'lucide-react';
import { isAdminPinSet } from '../lib/adminPin';
import { getPwaInstallState } from '../lib/pwaInstall';
import { useT } from '../lib/i18n';

const DISMISS_KEY = 'magida_launch_checklist_dismissed';

export function LaunchChecklist({
  productCount,
  salesCount,
}: {
  productCount: number;
  salesCount: number;
}) {
  const t = useT();
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1');

  if (dismissed) return null;

  const pinReady = isAdminPinSet();
  const pwaInstalled = getPwaInstallState().installed;
  const visionTried = (() => {
    try {
      return localStorage.getItem('magida_vision_visited') === '1';
    } catch {
      return false;
    }
  })();

  const steps = [
    {
      id: 'products',
      done: productCount > 0,
      label: t('launch.stepProducts'),
      to: '/admin/products',
    },
    {
      id: 'vision',
      done: visionTried,
      label: t('launch.stepVision'),
      to: '/admin/vision',
    },
    {
      id: 'sale',
      done: salesCount > 0,
      label: t('launch.stepFirstSale'),
      to: '/pos',
    },
    {
      id: 'pin',
      done: pinReady,
      label: t('launch.stepPin'),
      to: '/admin/settings',
    },
    {
      id: 'install',
      done: pwaInstalled,
      label: t('launch.stepInstall'),
      to: '/download',
    },
  ];

  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;

  const pct = Math.round((doneCount / steps.length) * 100);

  function handleDismiss() {
    localStorage.setItem(DISMISS_KEY, '1');
    setDismissed(true);
  }

  return (
    <div className="card p-4 sm:p-5 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0">
            <Rocket size={16} />
          </div>
          <div>
            <h2 className="font-display font-bold text-sm sm:text-base">{t('launch.title')}</h2>
            <p className="text-xs text-stone-400">
              {t('launch.progress', { done: doneCount, total: steps.length })}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          className="p-1.5 rounded-full hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-400"
          aria-label={t('common.close')}
        >
          <X size={14} />
        </button>
      </div>

      <div className="h-1.5 w-full rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
        <div className="h-full rounded-full bg-emerald-600 transition-all duration-500" style={{ width: `${pct}%` }} />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
        {steps.map((s) => (
          <Link
            key={s.id}
            to={s.to}
            className={`rounded-2xl p-3 border text-xs flex items-center justify-between gap-2 transition ${
              s.done
                ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200/60 dark:border-emerald-800/40 text-emerald-900 dark:text-emerald-200'
                : 'bg-stone-50/70 dark:bg-stone-950/40 border-stone-200/70 dark:border-stone-800 hover:border-stone-400'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {s.done ? (
                <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
              ) : (
                <Circle size={15} className="text-stone-300 dark:text-stone-600 shrink-0" />
              )}
              <span className={`font-semibold leading-snug ${s.done ? 'line-through opacity-75' : ''}`}>{s.label}</span>
            </div>
            {!s.done && <ArrowRight size={13} className="text-stone-400 shrink-0" />}
          </Link>
        ))}
      </div>
    </div>
  );
}
