import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from '../lib/api';
import { useT } from '../lib/i18n';

interface GoogleConfig {
  enabled: boolean;
  client_id: string | null;
}

interface GoogleCredentialResponse {
  credential?: string;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (config: {
            client_id: string;
            callback: (res: GoogleCredentialResponse) => void;
            auto_select?: boolean;
            cancel_on_tap_outside?: boolean;
            ux_mode?: 'popup' | 'redirect';
          }) => void;
          renderButton: (
            parent: HTMLElement,
            options: {
              type?: 'standard' | 'icon';
              theme?: 'outline' | 'filled_blue' | 'filled_black';
              size?: 'large' | 'medium' | 'small';
              text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
              shape?: 'rectangular' | 'pill' | 'circle' | 'square';
              width?: number;
              logo_alignment?: 'left' | 'center';
            }
          ) => void;
        };
      };
    };
  }
}

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
let gisScriptPromise: Promise<void> | null = null;
let cachedConfig: { value: GoogleConfig; fetchedAt: number } | null = null;
const CONFIG_TTL_MS = 60_000;

function loadGoogleScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.google?.accounts?.id) return Promise.resolve();
  if (gisScriptPromise) return gisScriptPromise;

  gisScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GIS_SCRIPT_URL}"]`) as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => {
        gisScriptPromise = null;
        reject(new Error('GIS load failed'));
      }, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisScriptPromise = null;
      reject(new Error('GIS load failed'));
    };
    document.head.appendChild(script);
  });

  return gisScriptPromise;
}

async function fetchGoogleConfig(): Promise<GoogleConfig> {
  if (cachedConfig && Date.now() - cachedConfig.fetchedAt < CONFIG_TTL_MS) {
    return cachedConfig.value;
  }
  const res = await api.get<GoogleConfig>('/auth/google/config', { timeout: 4000, noRetry: true });
  const value: GoogleConfig = {
    enabled: Boolean(res?.enabled && res?.client_id),
    client_id: res?.client_id || null,
  };
  cachedConfig = { value, fetchedAt: Date.now() };
  return value;
}

function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

interface GoogleSignInButtonProps {
  onCredential: (idToken: string) => void | Promise<void>;
  onError?: (message: string) => void;
  labelKey?: 'google.continueWith' | 'google.signInWith' | 'google.linkAccount';
  text?: 'continue_with' | 'signin_with' | 'signup_with';
  compact?: boolean;
  disabled?: boolean;
  className?: string;
}

export function GoogleSignInButton({
  onCredential,
  onError,
  labelKey = 'google.continueWith',
  text = 'continue_with',
  compact = false,
  disabled = false,
  className = '',
}: GoogleSignInButtonProps) {
  const t = useT();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const callbackRef = useRef(onCredential);
  const errorRef = useRef(onError);
  callbackRef.current = onCredential;
  errorRef.current = onError;

  const [state, setState] = useState<'loading' | 'ready' | 'unconfigured' | 'offline' | 'script_error'>('loading');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;

    async function setup() {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (active) setState('offline');
        return;
      }

      let cfg: GoogleConfig;
      try {
        cfg = await fetchGoogleConfig();
      } catch {
        if (active) setState('offline');
        return;
      }

      if (!active) return;
      if (!cfg.enabled || !cfg.client_id) {
        setState('unconfigured');
        return;
      }

      try {
        await loadGoogleScript();
      } catch {
        if (active) setState('script_error');
        return;
      }

      if (!active || !window.google?.accounts?.id || !containerRef.current) {
        if (active) setState('script_error');
        return;
      }

      window.google.accounts.id.initialize({
        client_id: cfg.client_id,
        ux_mode: 'popup',
        auto_select: false,
        cancel_on_tap_outside: true,
        callback: async (response) => {
          if (!response?.credential) {
            errorRef.current?.(t('google.authFailed'));
            return;
          }
          setBusy(true);
          try {
            await callbackRef.current(response.credential);
          } finally {
            setBusy(false);
          }
        },
      });

      const parent = containerRef.current;
      parent.innerHTML = '';
      const width = Math.min(360, Math.max(200, parent.clientWidth || (compact ? 220 : 320)));
      window.google.accounts.id.renderButton(parent, {
        type: 'standard',
        theme: 'outline',
        size: compact ? 'medium' : 'large',
        text,
        shape: 'pill',
        width,
        logo_alignment: 'left',
      });
      setState('ready');
    }

    void setup();
    return () => {
      active = false;
    };
  }, [compact, text, t]);

  function handleFallbackClick() {
    if (disabled || busy) return;
    if (state === 'unconfigured') {
      onError?.(t('google.notConfigured'));
    } else if (state === 'offline') {
      onError?.(t('google.offlineError'));
    } else if (state === 'script_error') {
      onError?.(t('google.loadFailed'));
    }
  }

  return (
    <div className={`w-full flex flex-col items-center ${className}`}>
      <div
        ref={containerRef}
        className={
          state === 'ready' && !busy && !disabled
            ? 'w-full flex justify-center min-h-[40px]'
            : 'hidden'
        }
      />
      {(state !== 'ready' || busy || disabled) && (
        <button
          type="button"
          onClick={handleFallbackClick}
          disabled={disabled || busy || state === 'loading'}
          className={`btn-secondary w-full rounded-full justify-center gap-2.5 ${
            compact ? 'text-xs py-1.5 px-3' : 'text-xs py-2.5 px-4'
          }`}
        >
          {busy || state === 'loading' ? <Loader2 size={15} className="animate-spin shrink-0" /> : <GoogleMark />}
          <span>{t(labelKey)}</span>
        </button>
      )}
    </div>
  );
}
