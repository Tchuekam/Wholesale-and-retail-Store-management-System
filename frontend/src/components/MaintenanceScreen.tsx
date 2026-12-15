import React from 'react';
import { AlertTriangle, Ban, Clock, RefreshCw, ShieldAlert, Store, Wrench } from 'lucide-react';

interface Props {
  mode?: 'maintenance' | 'suspended' | 'blocked';
  message?: string;
  reason?: string | null;
  endAt?: string | null;
  isAdmin?: boolean;
  onAdminOverride?: () => void;
}

export function MaintenanceScreen({
  mode = 'maintenance',
  message,
  reason,
  endAt,
  isAdmin = false,
  onAdminOverride,
}: Props) {
  const [timeLeft, setTimeLeft] = React.useState('');

  React.useEffect(() => {
    if (!endAt) return;

    const update = () => {
      const end = new Date(endAt).getTime();
      const diff = end - Date.now();
      if (diff <= 0) {
        setTimeLeft('bientôt disponible');
        return;
      }
      const h = Math.floor(diff / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      setTimeLeft(
        h > 0
          ? `environ ${h}h${m.toString().padStart(2, '0')} restante${h > 1 ? 's' : ''}`
          : `${m}:${s.toString().padStart(2, '0')} restantes`
      );
    };

    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [endAt]);

  const isSuspended = mode === 'suspended';
  const isBlocked = mode === 'blocked';

  const title = isBlocked
    ? 'Appareil bloqué par l\'administrateur'
    : isSuspended
      ? 'Accès au magasin suspendu'
      : 'Maintenance en cours';

  const bodyText =
    reason ||
    message ||
    (isBlocked
      ? 'Cet appareil ou navigateur a été désactivé par l\'administrateur de la plateforme Magida.'
      : isSuspended
        ? 'Ce magasin a été temporairement suspendu par l\'administrateur de la plateforme. Contactez le support pour réactiver l\'accès.'
        : 'MAGIDA est en cours de mise à jour. Vos données locales sont en sécurité et seront disponibles dès que la maintenance sera terminée.');

  const Icon = isBlocked ? Ban : isSuspended ? ShieldAlert : Wrench;

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-canvas dark:bg-stone-950 text-ink-900 dark:text-ink-50">
      <div className="max-w-md w-full card p-7 sm:p-8 space-y-6 animate-pop-in">
        {/* Icon emblem */}
        <div className="flex justify-center">
          <div
            className={`w-16 h-16 rounded-3xl flex items-center justify-center border ${
              isBlocked || isSuspended
                ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 border-rose-200/70 dark:border-rose-800/50'
                : 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border-amber-200/70 dark:border-amber-800/50'
            }`}
          >
            <Icon size={28} strokeWidth={2.1} />
          </div>
        </div>

        <div className="text-center space-y-2">
          <h1 className="font-display font-bold text-2xl tracking-tight text-ink-900 dark:text-ink-50">
            {title}
          </h1>

          <p className="text-stone-500 dark:text-stone-400 text-sm leading-relaxed">
            {bodyText}
          </p>

          {timeLeft && !isBlocked && !isSuspended && (
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/50 border border-amber-200/70 dark:border-amber-800/40 text-amber-700 dark:text-amber-300 text-xs font-semibold mt-2">
              <Clock size={13} />
              {timeLeft}
            </div>
          )}
        </div>

        {/* Status indicators */}
        <div className="inset-well space-y-2.5 text-xs">
          <div className="flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
            <span className="text-stone-600 dark:text-stone-300">
              Données locales <span className="font-semibold text-emerald-700 dark:text-emerald-400">sécurisées</span>
            </span>
          </div>
          <div className="flex items-center gap-2.5">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                isBlocked || isSuspended ? 'bg-rose-500' : 'bg-amber-500'
              }`}
            />
            <span className="text-stone-600 dark:text-stone-300">
              Accès serveur{' '}
              <span
                className={`font-semibold ${
                  isBlocked || isSuspended
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {isBlocked ? 'bloqué' : isSuspended ? 'suspendu' : 'en maintenance'}
              </span>
            </span>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-col gap-2.5">
          <button onClick={() => window.location.reload()} className="btn-primary w-full">
            <RefreshCw size={14} />
            Vérifier le statut
          </button>

          {!isBlocked && !isSuspended && isAdmin && onAdminOverride && (
            <button onClick={onAdminOverride} className="btn-ghost w-full">
              <AlertTriangle size={14} />
              Continuer en tant qu&apos;administrateur
            </button>
          )}
        </div>

        <div className="flex items-center justify-center gap-1.5 text-[11px] text-stone-400 pt-1">
          <Store size={12} />
          <span>MAGIDA — Store Management Platform</span>
        </div>
      </div>
    </div>
  );
}
