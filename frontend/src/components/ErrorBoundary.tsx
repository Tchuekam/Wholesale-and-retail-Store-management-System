import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { translateOutsideProvider } from '../lib/i18n';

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
        <div className="min-h-screen flex items-center justify-center p-4 bg-canvas dark:bg-stone-950 text-ink-900 dark:text-ink-50 font-sans">
          <div role="alert" className="card max-w-md w-full p-6 space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <AlertTriangle size={20} strokeWidth={2} />
              </div>
              <div>
                <h1 className="section-title">{translateOutsideProvider('crash.title')}</h1>
                <p className="text-sm text-stone-500 dark:text-stone-400 mt-1">{translateOutsideProvider('crash.body')}</p>
              </div>
            </div>

            {import.meta.env.DEV && this.state.error && (
              <div className="inset-well text-left font-mono text-[11px] text-rose-700 dark:text-rose-300 overflow-x-auto max-h-32">
                {this.state.error.message}
              </div>
            )}

            <div className="flex flex-col sm:flex-row-reverse gap-2">
              <button type="button" onClick={this.handleReload} className="btn-primary flex-1">
                <RefreshCw size={16} /> {translateOutsideProvider('crash.reload')}
              </button>
              <button type="button" onClick={this.handleReturnHome} className="btn-ghost flex-1">
                {translateOutsideProvider('crash.home')}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
