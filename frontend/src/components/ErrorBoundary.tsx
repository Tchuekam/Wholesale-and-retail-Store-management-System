import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Unhandled UI Error caught by ErrorBoundary:', error, errorInfo);
    // Send to telemetry — import lazily to avoid circular deps at module init
    try {
      import('../lib/analytics/errorTracker').then(({ reportBoundaryError }) => {
        reportBoundaryError(error, errorInfo.componentStack ?? '', window.location.pathname);
      }).catch(() => {});
    } catch {}
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleReturnHome = () => {
    window.location.href = '/';
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-4 bg-slate-900 text-white font-sans">
          <div className="max-w-md w-full p-6 rounded-3xl bg-slate-800 border border-slate-700 shadow-2xl text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-rose-500/20 text-rose-400 flex items-center justify-center mx-auto">
              <AlertTriangle size={28} />
            </div>
            <div>
              <h1 className="font-display font-extrabold text-xl">Une erreur est survenue</h1>
              <p className="text-xs text-slate-400 mt-1">
                L'application de caisse a rencontré un problème inattendu. Vos ventes enregistrées sont sécurisées en mémoire locale.
              </p>
            </div>

            {import.meta.env.DEV && this.state.error && (
              <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-700/60 text-left font-mono text-[11px] text-rose-300 overflow-x-auto max-h-32">
                {this.state.error.message}
              </div>
            )}

            <div className="space-y-2">
              <button
                onClick={this.handleReload}
                className="w-full min-h-[48px] rounded-2xl bg-royal-600 hover:bg-royal-500 text-white font-bold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98]"
              >
                <RefreshCw size={16} /> Recharger la Caisse
              </button>
              <button
                onClick={this.handleReturnHome}
                className="w-full min-h-[42px] rounded-2xl bg-slate-700/70 hover:bg-slate-700 text-slate-200 font-semibold text-xs transition"
              >
                Retour à l'accueil
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
