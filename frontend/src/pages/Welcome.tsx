import React, { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Store, ArrowRight, Sparkles, ShieldCheck, WifiOff, Users, AlertCircle } from 'lucide-react';
import { useAuth, ApiError, type GoogleProfile } from '../lib/auth';
import { homeFor } from '../components/ProtectedRoute';
import { CanvasField } from '../components/ui/Surface';
import { LanguageToggle } from '../components/LanguageCard';
import { InstallAppLink } from '../components/InstallAppBanner';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import { GoogleCreateStoreModal } from '../components/GoogleCreateStoreModal';
import { useT } from '../lib/i18n';

/**
 * First launch.
 *
 * A fresh installation opens on exactly two choices — try it, or set up the
 * shop for real — because those are the only two things a person opening a POS
 * for the first time actually wants. Everything else (staff, PIN, receipts) is
 * downstream of that decision.
 *
 * The page scrolls. It is short today, but it is the screen most likely to grow
 * translated copy, and a launch screen whose button falls below an unscrollable
 * fold is the same bug that made Logout unreachable in Seller Settings.
 */
export default function Welcome() {
  const { user, loading, setGuestMode, signInWithGoogle, completeGoogleSignup } = useAuth();
  const navigate = useNavigate();
  const t = useT();
  const [googleError, setGoogleError] = useState<string | null>(null);
  const [googleOnboarding, setGoogleOnboarding] = useState<{ token: string; profile: GoogleProfile } | null>(null);

  if (loading) return null;
  if (user) return <Navigate to={homeFor(user.role)} replace />;

  function handleGuest() {
    setGuestMode();
    navigate('/admin', { replace: true });
  }

  async function handleGoogleCredential(idToken: string) {
    setGoogleError(null);
    try {
      const result = await signInWithGoogle(idToken);
      if (result.status === 'signed_in') {
        navigate('/admin', { replace: true });
      } else {
        setGoogleOnboarding({ token: result.onboarding_token, profile: result.profile });
      }
    } catch (err: any) {
      setGoogleError(err instanceof ApiError ? err.message : t('google.authFailed'));
    }
  }

  return (
    <CanvasField className="overflow-y-auto overscroll-contain">
      <div className="min-h-dvh flex flex-col items-center justify-center px-4 py-8 pt-safe pb-safe">
        <div className="w-full max-w-md flex justify-end mb-3">
          <LanguageToggle />
        </div>

        <div className="w-full max-w-md card p-6 sm:p-8 animate-fade-in">
          <div className="flex flex-col items-center text-center">
            <div className="w-16 h-16 rounded-3xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm flex items-center justify-center mb-4">
              <Store size={30} strokeWidth={2.2} />
            </div>

            <h1 className="font-display font-black text-2xl sm:text-3xl tracking-tight text-ink-900 dark:text-ink-50 uppercase">
              {t('welcome.title')}
            </h1>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-2 leading-relaxed max-w-xs">
              {t('welcome.subtitle')}
            </p>
          </div>

          <div className="mt-7 space-y-2.5">
            <button type="button" onClick={handleGuest} className="btn-secondary w-full !py-3.5 text-sm" data-testid="continue-as-guest">
              <Sparkles size={16} />
              <span>{t('welcome.continueAsGuest')}</span>
            </button>

            <button
              type="button"
              onClick={() => navigate('/setup')}
              className="pill-action w-full !py-3.5 text-sm"
              data-testid="set-up-my-store"
            >
              <span>{t('welcome.setUpMyStore')}</span>
              <ArrowRight size={16} />
            </button>

            <div className="flex items-center gap-2 py-1">
              <span className="h-px flex-1 bg-stone-200 dark:bg-stone-800" />
              <span className="text-[10px] uppercase tracking-wider text-stone-400 font-semibold">{t('google.orDivider')}</span>
              <span className="h-px flex-1 bg-stone-200 dark:bg-stone-800" />
            </div>

            {googleError && (
              <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 text-xs font-semibold flex items-center gap-2 border border-rose-200/60 dark:border-rose-800">
                <AlertCircle size={15} className="shrink-0" />
                <span>{googleError}</span>
              </div>
            )}

            <GoogleSignInButton
              onCredential={handleGoogleCredential}
              onError={(msg) => setGoogleError(msg)}
              labelKey="google.continueWith"
              text="continue_with"
            />
            <p className="text-[11px] text-center text-stone-400">
              {t('stores.googleShortcutHint')}
            </p>
          </div>

          <div className="mt-6 pt-5 border-t border-stone-200/60 dark:border-stone-800 grid grid-cols-1 gap-2.5">
            <Reassurance icon={WifiOff} text={t('welcome.pointOffline')} />
            <Reassurance icon={ShieldCheck} text={t('welcome.pointPin')} />
            <Reassurance icon={Users} text={t('welcome.pointSellers')} />
          </div>

          <button
            type="button"
            onClick={() => navigate('/login')}
            className="w-full mt-5 text-xs text-stone-500 font-semibold py-1.5 hover:text-stone-800 dark:hover:text-stone-200"
          >
            {t('welcome.haveAccount')}
          </button>

          <div className="mt-2 text-center">
            <InstallAppLink />
          </div>
        </div>
      </div>

      <GoogleCreateStoreModal
        open={Boolean(googleOnboarding)}
        mode="google_signup"
        profile={googleOnboarding?.profile}
        onClose={() => setGoogleOnboarding(null)}
        onSubmit={async (data) => {
          if (!googleOnboarding) return;
          await completeGoogleSignup({
            onboarding_token: googleOnboarding.token,
            store_name: data.store_name,
            currency: data.currency,
            phone: data.phone,
            address: data.address,
            pin: data.pin,
          });
          setGoogleOnboarding(null);
          navigate('/admin', { replace: true });
        }}
      />
    </CanvasField>
  );
}

function Reassurance({ icon: Icon, text }: { icon: React.ElementType; text: string }) {
  return (
    <div className="flex items-center gap-2.5 text-[11px] text-stone-500 dark:text-stone-400">
      <Icon size={14} className="shrink-0 text-stone-400" />
      <span className="leading-relaxed">{text}</span>
    </div>
  );
}
