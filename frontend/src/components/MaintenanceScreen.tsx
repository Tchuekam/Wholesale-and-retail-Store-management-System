import React from 'react';
import { AlertTriangle, Clock, RefreshCw, Wrench } from 'lucide-react';

interface Props {
  message?: string;
  endAt?: string | null;
  isAdmin?: boolean;
  onAdminOverride?: () => void;
}

export function MaintenanceScreen({ message, endAt, isAdmin = false, onAdminOverride }: Props) {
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

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-950 text-white">
      <div className="max-w-lg w-full">
        {/* Animated glow orb */}
        <div className="flex justify-center mb-8">
          <div className="relative">
            <div className="w-24 h-24 rounded-full bg-amber-500/10 flex items-center justify-center animate-pulse">
              <div className="w-16 h-16 rounded-full bg-amber-500/20 flex items-center justify-center">
                <Wrench size={32} className="text-amber-400" />
              </div>
            </div>
            <div className="absolute -inset-4 rounded-full bg-amber-500/5 animate-ping" />
          </div>
        </div>

        <div className="text-center space-y-4">
          <h1 className="text-2xl font-extrabold text-white tracking-tight">
            Maintenance en cours
          </h1>

          <p className="text-slate-400 text-sm leading-relaxed max-w-md mx-auto">
            {message || 'MAGIDA est en cours de mise à jour. Vos données sont en sécurité et seront disponibles dès que la maintenance sera terminée.'}
          </p>

          {timeLeft && (
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-300 text-sm font-medium">
              <Clock size={14} />
              {timeLeft}
            </div>
          )}
        </div>

        {/* Status indicators */}
        <div className="mt-8 p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
          <div className="flex items-center gap-3 text-sm">
            <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span className="text-slate-400">Données locales <span className="text-emerald-400 font-medium">sécurisées</span></span>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
            <span className="text-slate-400">Serveur <span className="text-amber-400 font-medium">en maintenance</span></span>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <div className="w-2 h-2 rounded-full bg-slate-500" />
            <span className="text-slate-400">Synchronisation <span className="text-slate-500">suspendue</span></span>
          </div>
        </div>

        {/* Actions */}
        <div className="mt-6 flex flex-col gap-3">
          <button
            onClick={() => window.location.reload()}
            className="w-full py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sm font-medium text-slate-300 flex items-center justify-center gap-2 transition-all"
          >
            <RefreshCw size={14} />
            Vérifier si la maintenance est terminée
          </button>

          {isAdmin && onAdminOverride && (
            <button
              onClick={onAdminOverride}
              className="w-full py-3 rounded-2xl bg-royal-600/20 hover:bg-royal-600/30 border border-royal-600/30 text-sm font-medium text-royal-300 flex items-center justify-center gap-2 transition-all"
            >
              <AlertTriangle size={14} />
              Continuer en tant qu'administrateur
            </button>
          )}
        </div>

        <p className="text-center text-xs text-slate-600 mt-6">
          MAGIDA — Système de caisse intelligent
        </p>
      </div>
    </div>
  );
}
