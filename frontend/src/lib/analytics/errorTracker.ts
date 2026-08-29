/**
 * MAGIDA — Global Error & Crash Tracker
 *
 * Captures 3 categories of unhandled errors:
 *   1. window.onerror      — uncaught synchronous JS errors
 *   2. unhandledrejection  — uncaught Promise rejections
 *   3. React ErrorBoundary — render-phase errors (wired separately in ErrorBoundary.tsx)
 *
 * Deduplication: max MAX_UNIQUE_ERRORS unique error fingerprints per session.
 * Volume control: never sends the same error_type+message combo twice in a session.
 * Privacy: stack traces are trimmed and fingerprinted before sending. Never sent raw.
 */

import { trackError } from '../telemetry';
import { MagidaEvent } from './events';

let _initialized = false;

export function initErrorTracker(): void {
  if (_initialized || typeof window === 'undefined') return;
  _initialized = true;

  // 1. Synchronous JS errors
  window.addEventListener('error', (event: ErrorEvent) => {
    // Ignore resource load errors (img, script src) — these fire the same event
    if (event.target && event.target !== window) return;

    trackError(MagidaEvent.JS_ERROR, {
      error_type: 'js_error',
      message: event.message || 'Unknown JS error',
      stack: event.error?.stack,
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
      screen: getCurrentScreen(),
    }).catch(() => {});
  });

  // 2. Unhandled Promise rejections
  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    const message =
      typeof reason === 'string'
        ? reason
        : reason?.message || JSON.stringify(reason)?.slice(0, 200) || 'Unknown rejection';

    trackError(MagidaEvent.PROMISE_REJECTION, {
      error_type: 'promise_rejection',
      message,
      stack: reason?.stack,
      screen: getCurrentScreen(),
    }).catch(() => {});
  });
}

/** Get the current screen from the URL for error context. */
function getCurrentScreen(): string {
  try {
    const { routeToScreen } = require('./events');
    return routeToScreen(window.location.pathname);
  } catch {
    return window.location.pathname;
  }
}

/** Called by ErrorBoundary.tsx componentDidCatch */
export function reportBoundaryError(
  error: Error,
  componentStack: string,
  screen?: string
): void {
  trackError(MagidaEvent.APP_ERROR, {
    error_type: 'react_boundary',
    message: error.message || 'React render error',
    stack: componentStack,
    error_name: error.name,
    screen: screen ?? getCurrentScreen(),
  }).catch(() => {});
}
