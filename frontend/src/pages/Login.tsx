import React, { useEffect, useState } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import { Store, Loader2, WifiOff, Eye, EyeOff, AlertCircle, Server, Check } from 'lucide-react';
import { useAuth, ApiError, offlineAccountEmail } from '../lib/auth';
import { useT } from '../lib/i18n';
import {
  getSavedServerUrl,
  isNativeApp,
  needsServerUrl,
  normalizeServerUrl,
  setServerUrl,
  testServerUrl,
} from '../lib/serverUrl';
import { useConfirm } from '../components/ui/ConfirmDialog';
import { LanguageToggle } from '../components/LanguageCard';
import { CanvasField } from '../components/ui/Surface';

/**
 * Points the app at a server. Only reachable before sign-in, because a device
 * that cannot reach a server cannot get any further than this screen — and a
 * seller who has signed in must never be able to move the till to a different
 * shop's data by accident.
 */
function ServerAddressField() {
  const t = useT();
  const saved = getSavedServerUrl();
  const [open, setOpen] = useState(() => needsServerUrl());
  const [value, setValue] = useState(saved ?? '');
  const [state, setState] = useState<'idle' | 'testing' | 'ok' | 'unreachable' | 'invalid'>('idle');
  const [current, setCurrent] = useState(saved);

  async function save() {
    const base = normalizeServerUrl(value);
    if (!base) {
      setState('invalid');
      return;
    }
    setState('testing');
    const reachable = await testServerUrl(base);
    if (!reachable) {
      // Not saved: an address nothing answers on would only turn every later
      // failure into a mystery.
      setState('unreachable');
      return;
    }
    setServerUrl(base);
    setCurrent(base);
    setValue(base);
    setState('ok');
  }

  function reset() {
    setServerUrl(null);
    setCurrent(null);
    setValue('');
    setState('idle');
  }

  if (!open) {
    return (
      <div className="text-center mt-4">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-400 underline underline-offset-4
                     decoration-ink-300 min-h-[44px] px-4 transition hover:text-royal-600"
        >
          <Server size={13} />
          {current ? t('server.using', { url: current }) : t('server.title')}
        </button>
      </div>
    );
  }

  return (
    <div className="glass-panel mt-4 p-5 space-y-3">
      <div className="flex items-center gap-2">
        <Server size={15} className="text-ink-400 shrink-0" />
        <span className="label mb-0">{t('server.title')}</span>
      </div>

      <p className="text-xs leading-relaxed text-ink-500">
        {needsServerUrl() && !current ? t('server.needed') : t('server.hint')}
      </p>

      <input
        type="url"
        inputMode="url"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className="input"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setState('idle');
        }}
        placeholder={t('server.placeholder')}
      />

      {state === 'ok' && (
        <p className="flex items-center gap-1.5 text-xs font-medium text-success">
          <Check size={14} className="shrink-0" />
          {t('server.reachable')}
        </p>
      )}
      {(state === 'unreachable' || state === 'invalid') && (
        <p className="flex items-start gap-1.5 text-xs font-medium text-danger">
          <AlertCircle size={14} className="mt-px shrink-0" />
          {t(state === 'invalid' ? 'server.invalid' : 'server.unreachable')}
        </p>
      )}

      <div className="flex flex-wrap gap-2 pt-1">
        <button
          type="button"
          onClick={save}
          disabled={state === 'testing' || !value.trim()}
          className="btn-secondary min-h-[44px] rounded-xl text-sm flex-1"
        >
          {state === 'testing' && <Loader2 size={14} className="animate-spin" />}
          {state === 'testing' ? t('server.testing') : t('server.test')}
        </button>
        {current && (
          <button
            type="button"
            onClick={reset}
            className="text-xs font-medium text-ink-400 underline underline-offset-4 decoration-ink-300
                       min-h-[44px] px-3 transition hover:text-royal-600"
          >
            {t('server.reset')}
          </button>
        )}
      </div>
    </div>
  );
}

export default function Login() {
  const { user, login, forgetDevice } = useAuth();
  const t = useT();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [knownAccount, setKnownAccount] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [showServerField] = useState(() => isNativeApp() || getSavedServerUrl() !== null);

  // Prefill the account this device already knows, so an offline seller only
  // has to type a password.
  useEffect(() => {
    const known = offlineAccountEmail();
    if (known) {
      setEmail(known);
      setKnownAccount(known);
    }
  }, []);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  if (user) return <Navigate to={user.role === 'seller' ? '/pos' : '/admin'} replace />;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await login(email, password);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('auth.genericError'));
    } finally {
      setLoading(false);
    }
  }

  return (
    // Vertical breathing room lives on the inner column: pt-safe/pb-safe are
    // padding rules too, so putting py-* on the same element would fight them.
    <CanvasField className="flex items-center justify-center px-4 pt-safe pb-safe">
      <div className="w-full max-w-sm py-8 animate-fade-in">
        <div className="flex flex-col items-center text-center mb-7">
          <div className="w-16 h-16 rounded-3xl bg-gradient-to-br from-royal-500 to-royal-700 shadow-royal-glow flex items-center justify-center">
            <Store className="text-white" size={28} strokeWidth={2.2} />
          </div>
          <h1 className="font-display font-extrabold text-[27px] leading-tight tracking-tight text-ink-900 mt-5">
            {t('auth.title')}
          </h1>
          <p className="text-sm text-ink-500 mt-1.5">{t('auth.subtitle')}</p>
          {/* Reachable before sign-in, so a seller is never stuck on a language
              they cannot read just to get to Settings. */}
          <div className="mt-5">
            <LanguageToggle />
          </div>
        </div>

        {!online && (
          <div className="mb-4 flex items-start gap-2.5 rounded-2xl bg-warning-soft text-warning px-4 py-3 text-sm">
            <WifiOff size={16} className="mt-0.5 shrink-0" />
            <span className="min-w-0">
              <strong className="font-semibold">{t('auth.offlineBannerTitle')}</strong> {t('auth.offlineBannerBody')}
            </span>
          </div>
        )}

        {/* The one frosted surface on this screen — it is what the ambient
            gradient field behind it exists to make readable. */}
        <form onSubmit={handleSubmit} className="glass-panel p-6 sm:p-7 space-y-5">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl bg-danger-soft text-danger px-4 py-3 text-sm font-medium"
            >
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <span className="min-w-0">{error}</span>
            </div>
          )}

          <div>
            <label className="label" htmlFor="email">
              {t('auth.email')}
            </label>
            <input
              id="email"
              type="email"
              inputMode="email"
              autoComplete="username"
              required
              className="input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@store.com"
            />
          </div>

          <div>
            <label className="label" htmlFor="password">
              {t('auth.password')}
            </label>
            <div className="relative">
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                className="input pr-12"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex items-center justify-center
                           w-11 h-11 rounded-xl text-ink-400 transition hover:text-royal-600 active:scale-95"
                aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
              >
                {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
              </button>
            </div>
          </div>

          <button type="submit" disabled={loading} className="btn-primary w-full min-h-[52px] rounded-2xl text-[15px] mt-1">
            {loading && <Loader2 size={16} className="animate-spin" />}
            {loading ? t('auth.signingIn') : t('auth.signIn')}
          </button>
        </form>

        {/* Only the app build can be pointed at the wrong place: on the web the
            API is always same-origin. Hidden on the web unless somebody has
            already set an override and might need to clear it. */}
        {showServerField && <ServerAddressField />}

        <p className="text-center text-xs leading-relaxed text-ink-400 mt-6 px-6">{t('auth.keepsSelling')}</p>

        {knownAccount && (
          <div className="text-center mt-2">
            <button
              onClick={async () => {
                const ok = await confirm({
                  title: t('auth.forgetTitle', { email: knownAccount }),
                  message: t('auth.forgetBody'),
                  confirmLabel: t('auth.forgetConfirm'),
                  destructive: true,
                });
                if (ok) {
                  forgetDevice();
                  setKnownAccount(null);
                  setEmail('');
                }
              }}
              className="text-xs font-medium text-ink-400 underline underline-offset-4 decoration-ink-300
                         min-h-[44px] px-4 transition hover:text-royal-600"
            >
              {t('auth.forgetDevice', { email: knownAccount })}
            </button>
          </div>
        )}
      </div>
    </CanvasField>
  );
}
