import React, { useEffect, useState } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import { Store, Loader2, WifiOff, Eye, EyeOff, AlertCircle } from 'lucide-react';
import { useAuth, ApiError, offlineAccountEmail } from '../lib/auth';
import { useT } from '../lib/i18n';
import { useConfirm } from '../components/ui/ConfirmDialog';
import { LanguageToggle } from '../components/LanguageCard';
import { CanvasField } from '../components/ui/Surface';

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
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <button type="submit" disabled={loading} className="btn-primary w-full min-h-[52px] rounded-2xl text-[15px] mt-1">
            {loading && <Loader2 size={17} className="animate-spin" />}
            {loading ? t('auth.signingIn') : t('auth.signIn')}
          </button>
        </form>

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
