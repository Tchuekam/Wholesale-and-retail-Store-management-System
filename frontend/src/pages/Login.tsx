import React, { useEffect, useState } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import {
  Store,
  Loader2,
  Lock,
  QrCode,
  Sparkles,
  ArrowRight,
  AlertCircle,
  Eye,
  EyeOff,
  Server,
  RefreshCw,
  User,
  Smartphone,
  KeyRound,
} from 'lucide-react';
import { useAuth, ApiError } from '../lib/auth';
import { useT } from '../lib/i18n';
import { api } from '../lib/api';
import { getCachedStaffList, cacheStaffList, type OfflineUser, type PresetAccountInfo } from '../lib/offlineAuth';
import { discoverLocalHubs, DiscoveredHub } from '../lib/discovery';
import { setServerUrl, getSavedServerUrl, normalizeServerUrl, testServerUrl } from '../lib/serverUrl';
import { PinPad } from '../components/PinPad';
import { QRScannerModal } from '../components/QRScannerModal';
import { EmergencyCredentialsModal } from '../components/EmergencyCredentialsModal';
import { LanguageToggle } from '../components/LanguageCard';
import { InstallAppLink } from '../components/InstallAppBanner';
import { CanvasField } from '../components/ui/Surface';

export default function Login() {
  const { user, login, loginWithPin, signInAsSeller, setGuestMode, setupRequired, store } = useAuth();
  const t = useT();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'staff_select' | 'pin_entry' | 'password'>('staff_select');
  const [selectedStaff, setSelectedStaff] = useState<OfflineUser | null>(null);

  /**
   * Who the PIN pad is signing in — a staff id, or an emergency account's email.
   *
   * The emergency accounts are not in the staff list on purpose, so they have no
   * id this device can know. `/auth/pin-login` accepts either, and so does the
   * offline verifier, so the address is a perfectly good identity for them.
   */
  const [pinIdentity, setPinIdentity] = useState<number | string | null>(null);

  const [staff, setStaff] = useState<OfflineUser[]>(() => getCachedStaffList());
  const [loadingStaff, setLoadingStaff] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [emergencyModalOpen, setEmergencyModalOpen] = useState(false);
  const [discoveredHub, setDiscoveredHub] = useState<DiscoveredHub | null>(null);
  const [guestAllowed, setGuestAllowed] = useState(true);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [manualServerUrl, setManualServerUrl] = useState(() => getSavedServerUrl() || '');
  const [manualState, setManualState] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle');

  const checkGuestAvailability = async () => {
    try {
      const status = await api.get<{ setup_completed?: boolean; guest_allowed?: boolean }>('/setup/status', {
        timeout: 3000,
        noRetry: true,
      });
      if (typeof status?.guest_allowed === 'boolean') {
        setGuestAllowed(status.guest_allowed);
      } else if (status?.setup_completed === true) {
        setGuestAllowed(false);
      }
    } catch {
      // Offline / static host — keep current availability
    }
  };

  const runDiscovery = async () => {
    setIsDiscovering(true);
    try {
      const hubs = await discoverLocalHubs();
      if (hubs.length > 0) {
        setDiscoveredHub(hubs[0]);
        if (hubs[0].setup_completed === true) setGuestAllowed(false);
        setServerUrl(hubs[0].url);
        fetchStaff();
        void checkGuestAvailability();
      }
    } catch {}
    setIsDiscovering(false);
  };

  const fetchStaff = async () => {
    setLoadingStaff(true);
    try {
      const res = await api.get<{ staff: OfflineUser[] }>('/devices/staff-list', { timeout: 3000 });
      if (res?.staff?.length) {
        setStaff(res.staff);
        await cacheStaffList(res.staff);
      }
    } catch {
      const cached = getCachedStaffList();
      if (cached.length) setStaff(cached);
    } finally {
      setLoadingStaff(false);
    }
  };

  useEffect(() => {
    runDiscovery();
    fetchStaff();
    void checkGuestAvailability();
  }, []);

  if (user) return <Navigate to={user.role === 'seller' ? '/pos' : '/admin'} replace />;

  /**
   * A staff member tapped their card.
   *
   * Cashiers go straight to the till. That is the authentication model, not a
   * shortcut: a seller's identity is "the person standing at this till", their
   * session can only reach the POS, and everything that changes the shop is
   * behind the Admin PIN no matter who is signed in. Asking a cashier for a
   * credential in front of a queue buys nothing and costs a sale.
   *
   * Managers and owners still authenticate, by PIN or password depending on what
   * their account actually has.
   */
  const handleStaffPick = async (member: OfflineUser) => {
    setSelectedStaff(member);
    setPinIdentity(member.id);
    setError(null);

    if (member.role === 'seller') {
      setLoading(true);
      try {
        await signInAsSeller(member);
        navigate('/pos', { replace: true });
      } catch (err: any) {
        setError(err instanceof ApiError ? err.message : t('auth.sellerEntryFailed'));
      } finally {
        setLoading(false);
      }
      return;
    }

    // An account with a password but no PIN must not be sent to the PIN pad —
    // the password would be checked against a PIN that does not exist and fail
    // as "Incorrect PIN".
    if (member.has_pin === false) {
      setEmail(member.email);
      setPassword('');
      setMode('password');
    } else {
      setMode('pin_entry');
    }
  };

  const handlePinSubmit = async (pin: string) => {
    const identity = pinIdentity ?? selectedStaff?.id;
    if (identity === null || identity === undefined) return;
    setError(null);
    setLoading(true);
    try {
      await loginWithPin(identity, pin);
      navigate('/', { replace: true });
    } catch (err: any) {
      setError(err instanceof ApiError ? err.message : t('auth.incorrectPin'));
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await login(email, password);
      navigate('/', { replace: true });
    } catch (err: any) {
      setError(err instanceof ApiError ? err.message : t('auth.genericError'));
    } finally {
      setLoading(false);
    }
  };

  /**
   * Emergency access, PIN. The account is addressed by email because it has no
   * card on this screen and therefore no id — see `pinIdentity`.
   */
  const handleEmergencyPin = (account: PresetAccountInfo) => {
    setEmergencyModalOpen(false);
    setError(null);
    setSelectedStaff({
      id: -1,
      store_id: 1,
      role: account.role,
      name: account.name,
      email: account.email,
      max_discount_percent: account.role === 'admin' ? 100 : account.role === 'manager' ? 20 : 10,
      has_pin: true,
      has_password: true,
    });
    setPinIdentity(account.email);
    setMode('pin_entry');
  };

  /** Emergency access, password. Prefilled so a shop in trouble only taps once. */
  const handleEmergencyPassword = (account: PresetAccountInfo) => {
    setEmergencyModalOpen(false);
    setError(null);
    setEmail(account.email);
    setPassword(account.password);
    setMode('password');
  };

  function handleGuest() {
    setGuestMode();
    navigate('/admin', { replace: true });
  }

  const handleManualSave = async () => {
    const base = normalizeServerUrl(manualServerUrl);
    if (!base) {
      setManualState('fail');
      return;
    }
    setManualState('testing');
    const ok = await testServerUrl(base);
    if (!ok) {
      setManualState('fail');
      return;
    }
    setServerUrl(base);
    setManualState('ok');
    fetchStaff();
  };

  return (
    <CanvasField className="flex flex-col items-center justify-center min-h-screen px-4 py-8">
      {/* Top Floating Language Switcher */}
      <div className="w-full max-w-md flex justify-end mb-3">
        <LanguageToggle />
      </div>

      <div className="w-full max-w-md card p-6 sm:p-8 animate-fade-in relative">
        {/* Store Brand Header */}
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-14 h-14 rounded-3xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm flex items-center justify-center mb-3">
            <Store size={26} strokeWidth={2.2} />
          </div>
          <h1 className="page-title text-xl sm:text-2xl">
            {store?.name || discoveredHub?.store_name || 'MAGIDA'}
          </h1>
          <p className="meta-label mt-1">{t('auth.systemSubtitle')}</p>
        </div>

        {/* Setup Wizard Banner for fresh installs */}
        {setupRequired && (
          <div className="mb-6 p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/60 dark:border-amber-800/40 text-center animate-scale-in">
            <Sparkles className="mx-auto text-amber-600 dark:text-amber-400 mb-1.5" size={22} />
            <h2 className="text-xs font-bold text-ink-900 dark:text-ink-50">{t('auth.welcomeTitle')}</h2>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5 mb-3">
              {t('auth.setupNeeded')}
            </p>
            <button
              type="button"
              onClick={() => navigate('/setup')}
              className="pill-action w-full"
            >
              <span>{t('auth.startSetup')}</span>
              <ArrowRight size={13} />
            </button>
          </div>
        )}

        {/* Local Discovery Status Banner */}
        {discoveredHub && (
          <div className="mb-5 px-3.5 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/60 dark:border-emerald-800/40 flex items-center justify-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span>{t('auth.storeConnected', { name: discoveredHub.store_name })}</span>
          </div>
        )}

        {/* MODE 1: CASHIER / STAFF SELECT */}
        {mode === 'staff_select' && (
          <div className="space-y-4 animate-scale-in">
            <div className="text-center">
              <h2 className="section-title text-sm">
                {t('auth.selectAccount')}
              </h2>
              <p className="meta-label mt-0.5">{t('auth.sellerTapHint')}</p>
            </div>

            {/* Seller entry can fail (revoked account, deactivated seller), and
                this mode has no other place to say so. */}
            {error && (
              <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 text-xs font-semibold flex items-center gap-2 animate-shake border border-rose-200/60 dark:border-rose-800">
                <AlertCircle size={15} className="shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {loadingStaff && staff.length === 0 ? (
              <div className="py-8 flex flex-col items-center justify-center">
                <Loader2 size={22} className="animate-spin text-stone-900 dark:text-stone-100 mb-2" />
                <span className="text-xs text-stone-400">{t('auth.loadingCashiers')}</span>
              </div>
            ) : staff.length > 0 ? (
              <div className="grid grid-cols-2 gap-2.5 max-h-72 overflow-y-auto pr-1">
                {staff.map((member) => (
                  <button
                    key={member.id}
                    type="button"
                    onClick={() => handleStaffPick(member)}
                    disabled={loading && selectedStaff?.id === member.id}
                    className="inset-well p-3.5 flex flex-col items-center text-center group hover:border-stone-400 dark:hover:border-stone-600 transition active:scale-95"
                  >
                    <div className="w-11 h-11 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 font-display font-bold text-sm flex items-center justify-center mb-2 group-hover:scale-105 transition-transform shadow-xs">
                      {member.name.slice(0, 2).toUpperCase()}
                    </div>
                    <span className="text-xs font-bold text-ink-900 dark:text-ink-50 line-clamp-1">
                      {member.name}
                    </span>
                    <span className="text-[10px] font-medium text-stone-400 capitalize mt-0.5">
                      {loading && selectedStaff?.id === member.id ? (
                        <Loader2 size={11} className="animate-spin inline" />
                      ) : (
                        member.role
                      )}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="py-5 px-4 rounded-2xl bg-stone-50 dark:bg-stone-900/60 border border-stone-200/60 dark:border-stone-800 text-center space-y-3.5 animate-scale-in">
                <div className="w-10 h-10 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 mx-auto flex items-center justify-center shadow-xs">
                  <Smartphone size={20} strokeWidth={2.2} />
                </div>
                <div>
                  <h3 className="text-xs font-bold text-ink-900 dark:text-ink-50">Bienvenue sur Magida !</h3>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5 leading-relaxed">
                    Entrez directement dans l’application en accès libre, ou connectez cet appareil à votre boutique.
                  </p>
                </div>
                <div className="pt-1 flex flex-col gap-2">
                  {guestAllowed && (
                    <button
                      type="button"
                      onClick={handleGuest}
                      className="pill-action w-full text-xs !py-2.5"
                    >
                      <span>{t('welcome.continueAsGuest')}</span>
                      <ArrowRight size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setScannerOpen(true)}
                    className="btn-secondary w-full text-xs !py-2.5"
                  >
                    <QrCode size={14} />
                    <span>Connecter à l’ordinateur de caisse</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('password')}
                    className="text-xs text-stone-500 font-semibold py-1 hover:underline"
                  >
                    <Lock size={12} className="inline mr-1" />
                    <span>Connexion E-mail & Mot de passe</span>
                  </button>
                </div>
              </div>
            )}

            {/* Bottom Actions for when staff exist */}
            {staff.length > 0 && (
              <div className="pt-3 border-t border-stone-200/60 dark:border-stone-800 flex flex-col gap-2">
                {guestAllowed && (
                  <button
                    type="button"
                    onClick={handleGuest}
                    className="pill-action w-full text-xs !py-2.5"
                  >
                    <span>{t('welcome.continueAsGuest')}</span>
                    <ArrowRight size={13} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setMode('password')}
                  className="btn-secondary w-full text-xs !py-2"
                >
                  <Lock size={13} /> {t('auth.signInWithPassword')}
                </button>

                <button
                  type="button"
                  onClick={() => setScannerOpen(true)}
                  className="text-xs text-stone-700 dark:text-stone-300 font-semibold py-1 flex items-center justify-center gap-1.5 hover:underline"
                >
                  <QrCode size={14} /> {t('auth.scanQr')}
                </button>
              </div>
            )}

            {/* Emergency access is deliberately outside the `staff.length > 0`
                branch above. It used to render only when the device already had
                a staff list, which hid it on exactly the devices most likely to
                need it: a fresh install, or a till whose staff list never
                loaded. */}
            <button
              type="button"
              onClick={() => setEmergencyModalOpen(true)}
              className="w-full text-xs text-amber-700 dark:text-amber-400 bg-amber-500/10 hover:bg-amber-500/20 font-semibold py-1.5 px-3 rounded-full flex items-center justify-center gap-1.5 transition border border-amber-500/20"
            >
              <KeyRound size={13} />
              <span>Identifiants de secours (Emergency Access)</span>
            </button>
          </div>
        )}

        {/* MODE 2: PIN ENTRY */}
        {mode === 'pin_entry' && selectedStaff && (
          <div className="animate-scale-in">
            <PinPad
              title={selectedStaff.name}
              subtitle={t('auth.enterPinFor', { role: selectedStaff.role })}
              onComplete={handlePinSubmit}
              onCancel={() => {
                setMode('staff_select');
                setError(null);
              }}
              loading={loading}
              error={error}
            />

            {/* Give all users an easy way to switch from PIN pad to password sign-in */}
            <button
              type="button"
              onClick={() => {
                setEmail(selectedStaff.email || '');
                setPassword('');
                setError(null);
                setPinIdentity(null);
                setMode('password');
              }}
              className="w-full mt-3 text-xs text-stone-500 font-semibold py-1.5 flex items-center justify-center gap-1.5 hover:text-stone-800 dark:hover:text-stone-200"
            >
              <Lock size={13} /> {t('auth.signInWithPassword')}
            </button>
          </div>
        )}

        {/* MODE 3: EMAIL / PASSWORD SIGN IN */}
        {mode === 'password' && (
          <form onSubmit={handlePasswordSubmit} className="space-y-4 animate-scale-in">
            <div>
              <h2 className="section-title text-sm text-center mb-0.5">
                {t('auth.adminSignIn')}
              </h2>
              <p className="meta-label text-center mb-3">{t('auth.adminSignInSubtitle')}</p>
            </div>

            {error && (
              <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 text-xs font-semibold flex items-center gap-2 animate-shake border border-rose-200/60 dark:border-rose-800">
                <AlertCircle size={15} className="shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div>
              <label className="label">
                {t('auth.emailOrUser')}
              </label>
              <input
                type="text"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@store.com"
                className="input"
              />
            </div>

            <div>
              <label className="label">
                {t('auth.password')}
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="input pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="pill-action w-full !py-3"
            >
              {loading && <Loader2 size={15} className="animate-spin" />}
              <span>{t('auth.signIn')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setMode('staff_select');
                setError(null);
              }}
              className="w-full text-xs text-stone-500 font-semibold py-1.5 text-center hover:text-stone-800 dark:hover:text-stone-200"
            >
              {t('auth.backToCashiers')}
            </button>
          </form>
        )}

        {/* Discreet Download & Diagnostics Links */}
        <div className="text-center mt-5 pt-3 border-t border-stone-200/60 dark:border-stone-800 flex flex-col items-center gap-2">
          <InstallAppLink />
          <button
            type="button"
            onClick={() => setShowAdvanced(!showAdvanced)}
            className="text-[11px] font-medium text-stone-400 hover:text-stone-800 dark:hover:text-stone-200 flex items-center justify-center gap-1 mx-auto"
          >
            <Server size={12} /> {showAdvanced ? t('auth.hideNetwork') : t('auth.advancedNetwork')}
          </button>
        </div>

        {/* Advanced Network Diagnostics Panel */}
        {showAdvanced && (
          <div className="mt-3 p-4 inset-well space-y-3 animate-fade-in">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-stone-700 dark:text-stone-300">{t('auth.hubUrl')}</span>
              <button onClick={runDiscovery} className="text-stone-900 dark:text-stone-100 text-[11px] flex items-center gap-1 font-semibold">
                <RefreshCw size={11} className={isDiscovering ? 'animate-spin' : ''} /> {t('auth.rescanLan')}
              </button>
            </div>
            <input
              type="text"
              value={manualServerUrl}
              onChange={(e) => {
                setManualServerUrl(e.target.value);
                setManualState('idle');
              }}
              placeholder="e.g. 192.168.1.50:4000"
              className="input text-xs py-1.5 font-mono"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleManualSave}
                disabled={manualState === 'testing'}
                className="btn-secondary text-xs flex-1 py-1.5 rounded-full"
              >
                {manualState === 'testing' ? 'Testing...' : t('auth.saveAndTest')}
              </button>
            </div>
            {manualState === 'ok' && <p className="text-[11px] text-emerald-600 font-medium">✓ {t('auth.connSuccess')}</p>}
            {manualState === 'fail' && <p className="text-[11px] text-rose-600 font-medium">✗ {t('auth.connFail')}</p>}
          </div>
        )}
      </div>

      {/* QR Scanner Modal */}
      <QRScannerModal
        isOpen={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onSuccess={() => {
          fetchStaff();
        }}
      />

      {/* Emergency Credentials Modal */}
      <EmergencyCredentialsModal
        isOpen={emergencyModalOpen}
        onClose={() => setEmergencyModalOpen(false)}
        onUsePin={handleEmergencyPin}
        onUsePassword={handleEmergencyPassword}
      />
    </CanvasField>
  );
}
