import React from 'react';
import { Ban, Clock, RefreshCw, ShieldAlert, Store, Wrench } from 'lucide-react';
import { useT } from '../lib/i18n';

interface Props {
  mode?: 'maintenance' | 'suspended' | 'blocked';
  message?: string;
  reason?: string | null;
  endAt?: string | null;
}

export function MaintenanceScreen({ mode = 'maintenance', message, reason, endAt }: Props) {
  const t = useT();
  const [timeLeft, setTimeLeft] = React.useState('');

  React.useEffect(() => {
    if (!endAt) return;
    const end = new Date(endAt).getTime();
    if (Number.isNaN(end)) return;

    const update = () => {
      const diff = end - Date.now();
      if (diff <= 0) {
        setTimeLeft(t('maintenance.endingSoon'));
        return;
      }
      const h = Math.floor(diff / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      setTimeLeft(
        h > 0
          ? t('maintenance.timeLeftHours', { h, m: m.toString().padStart(2, '0') })
          : t('maintenance.timeLeftMinutes', { m, s: s.toString().padStart(2, '0') })
      );
    };

    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [endAt, t]);

  const isSuspended = mode === 'suspended';
  const isBlocked = mode === 'blocked';
  const isLockedOut = isBlocked || isSuspended;

  const title = t(isBlocked ? 'maintenance.blockedTitle' : isSuspended ? 'maintenance.suspendedTitle' : 'maintenance.title');
  const bodyText =
    reason ||
    message ||
    t(isBlocked ? 'maintenance.blockedBody' : isSuspended ? 'maintenance.suspendedBody' : 'maintenance.body');
  const serverState = t(isBlocked ? 'maintenance.serverBlocked' : isSuspended ? 'maintenance.serverSuspended' : 'maintenance.serverMaintenance');

  const Icon = isBlocked ? Ban : isSuspended ? ShieldAlert : Wrench;

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-canvas dark:bg-stone-950 text-ink-900 dark:text-ink-50">
      <div role="alert" className="max-w-md w-full card p-7 sm:p-8 space-y-6">
        <div className="flex justify-center">
          <div
            className={`w-14 h-14 rounded-2xl flex items-center justify-center ${
              isLockedOut
                ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400'
                : 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400'
            }`}
          >
            <Icon size={26} strokeWidth={2} />
          </div>
        </div>

        <div className="text-center space-y-2">
          <h1 className="font-display font-bold text-2xl tracking-tight text-ink-900 dark:text-ink-50">{title}</h1>
          <p className="text-stone-500 dark:text-stone-400 text-sm leading-relaxed">{bodyText}</p>

          {timeLeft && !isLockedOut && (
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 text-xs font-semibold mt-2 tabular-nums">
              <Clock size={13} />
              {timeLeft}
            </div>
          )}
        </div>

        <dl className="inset-well space-y-2.5 text-xs">
          <div className="flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
            <dt className="text-stone-600 dark:text-stone-300">{t('maintenance.localData')}</dt>
            <dd className="ml-auto font-semibold text-emerald-700 dark:text-emerald-400">{t('maintenance.localDataSafe')}</dd>
          </div>
          <div className="flex items-center gap-2.5">
            <span className={`w-2 h-2 rounded-full shrink-0 ${isLockedOut ? 'bg-rose-500' : 'bg-amber-500'}`} aria-hidden="true" />
            <dt className="text-stone-600 dark:text-stone-300">{t('maintenance.serverAccess')}</dt>
            <dd className={`ml-auto font-semibold ${isLockedOut ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400'}`}>
              {serverState}
            </dd>
          </div>
        </dl>

        <button type="button" onClick={() => window.location.reload()} className="btn-primary w-full">
          <RefreshCw size={14} />
          {t('maintenance.checkAgain')}
        </button>

        <div className="flex items-center justify-center gap-1.5 text-[11px] text-stone-400 pt-1">
          <Store size={12} />
          <span>MAGIDA</span>
        </div>
      </div>
    </div>
  );
}
