import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Store,
  KeyRound,
  Loader2,
  Save,
  Printer,
  Globe,
  User,
  ShieldCheck,
  Shield,
  Wifi,
  Smartphone,
  RefreshCw,
  LogOut,
  CheckCircle2,
  Lock,
  ArrowRight,
  Eye,
  EyeOff,
  Sparkles,
  AlertCircle,
  ExternalLink,
  Plus,
} from 'lucide-react';
import { api, setToken, shouldFallBackOffline } from '../../lib/api';
import { queueOutboxAction } from '../../lib/offlineData';
import { setJsonMeta, META } from '../../db/dexie';
import { readSession, writeSession } from '../../lib/session';
import { rememberCredential } from '../../lib/offlineAuth';
import { useAuth, type StoreProfile } from '../../lib/auth';
import { useToast } from '../../components/ui/Toast';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { setCurrency } from '../../lib/format';
import { ReceiptSheet } from '../../components/Receipt';
import { LanguageCard } from '../../components/LanguageCard';
import { ImageUploader } from '../../components/ImageUploader';
import { GoogleSignInButton } from '../../components/GoogleSignInButton';
import { GoogleCreateStoreModal } from '../../components/GoogleCreateStoreModal';
import { roleLabelKey } from '../../lib/people';
import {
  getApiBase,
  getSavedServerUrl,
  setServerUrl,
  normalizeServerUrl,
  testServerUrl,
} from '../../lib/serverUrl';
import { discoverLocalHubs } from '../../lib/discovery';
import { AdminPinNotSetBanner } from '../../components/AdminPinGate';
import { adminPinUpdatedAt, clearAdminPin, isAdminPinSet, pinRejectionKey, setAdminPin, validatePin } from '../../lib/adminPin';
import type { ReceiptData } from '../../lib/receipt';
import { useT } from '../../lib/i18n';

/** A fixed sample so the admin can see exactly what a customer will be handed. */
const SAMPLE_RECEIPT: ReceiptData = {
  receipt_number: 'A1B2-0042',
  created_at: new Date().toISOString(),
  seller_name: 'Awa Ngono',
  items: [
    { product_name: 'Coca-Cola 50cl', quantity: 2, unit_price: 600, subtotal: 1200 },
    { product_name: 'Baguette', quantity: 3, unit_price: 250, subtotal: 750 },
  ],
  subtotal: 1950,
  discount: 0,
  total: 1950,
  payment_method: 'cash',
  amount_paid: 2000,
  change: 50,
  synced: true,
};

const CURRENCIES = ['XAF', 'XOF', 'NGN', 'GHS', 'USD', 'EUR'];

export default function Settings() {
  const { store, stores, user, offlineSession, refreshStore, claimAdminAccount, linkGoogleAccount, unlinkGoogleAccount, createStore, switchStore, logout } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const t = useT();

  return (
    <div className="space-y-4 max-w-3xl pb-16">
      <div>
        <h1 className="font-display font-extrabold text-xl sm:text-2xl">{t('settings.title')}</h1>
        <p className="text-xs text-ink/40 mt-0.5">{t('settings.subtitle')}</p>
      </div>

      {/* 1. Admin Account & Optional Security Management */}
      <AdminAccountSection
        user={user}
        claimAdminAccount={claimAdminAccount}
        linkGoogleAccount={linkGoogleAccount}
        unlinkGoogleAccount={unlinkGoogleAccount}
        logout={logout}
        refreshStore={refreshStore}
        toast={toast}
        confirm={confirm}
      />

      {/* 1b. Multi-Store Management */}
      {!user?.is_guest && !offlineSession && (
        <MyStoresSection
          store={store}
          stores={stores}
          createStore={createStore}
          switchStore={switchStore}
          toast={toast}
        />
      )}

      {/* 2. Device & Network Server Connection */}
      <NetworkConnectionSection toast={toast} />

      {/* 3. Language Selection */}
      <LanguageCard />

      {/* 4. Store Details on Receipt */}
      <StoreForm store={store} onSaved={refreshStore} toast={toast} />

      {/* 5. Live Receipt Preview */}
      <ReceiptPreview />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 1. Admin Account & Security Management                                     */
/* -------------------------------------------------------------------------- */

function AdminAccountSection({
  user,
  claimAdminAccount,
  linkGoogleAccount,
  unlinkGoogleAccount,
  logout,
  refreshStore,
  toast,
  confirm,
}: {
  user: any;
  claimAdminAccount: (data: { name: string; email?: string; password?: string; pin?: string }) => Promise<void>;
  linkGoogleAccount: (idToken: string) => Promise<void>;
  unlinkGoogleAccount: () => Promise<void>;
  logout: () => void;
  refreshStore: () => Promise<void>;
  toast: ReturnType<typeof useToast>;
  confirm: ReturnType<typeof useConfirm>;
}) {
  const t = useT();
  const navigate = useNavigate();
  const isGuest = Boolean(user?.is_guest);

  // Form for Guest -> Admin Registration
  const [adminName, setAdminName] = useState(user?.name === 'Administrateur' ? '' : user?.name || '');
  const [adminEmail, setAdminEmail] = useState(user?.email === 'admin@store.local' ? '' : user?.email || '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [pin, setPin] = useState('');
  const [savingAccount, setSavingAccount] = useState(false);

  // Form for Password change/set
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeatPassword, setRepeatPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

  // Form for PIN change/set
  const [showPinModal, setShowPinModal] = useState(false);
  const [customPin, setCustomPin] = useState('');
  const [savingPin, setSavingPin] = useState(false);

  async function handleClaimSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!adminName.trim()) {
      toast.error('Veuillez renseigner le nom de l’administrateur.');
      return;
    }
    if (password && password.length < 6) {
      toast.error(t('settings.passwordTooShort'));
      return;
    }
    setSavingAccount(true);
    try {
      await claimAdminAccount({
        name: adminName.trim(),
        email: adminEmail.trim() || undefined,
        password: password.trim() || undefined,
        pin: pin.trim() || undefined,
      });
      await refreshStore();
      toast.success(t('settings.accountRegistered'));
      setPassword('');
      setPin('');
    } catch (err: any) {
      toast.error(err.message || 'Erreur lors de l’enregistrement du compte.');
    } finally {
      setSavingAccount(false);
    }
  }

  async function handlePasswordUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword.length < 6) {
      toast.error(t('settings.passwordTooShort'));
      return;
    }
    if (newPassword !== repeatPassword) {
      toast.error(t('settings.passwordMismatch'));
      return;
    }
    setChangingPassword(true);
    try {
      const res = await api.post<{ ok?: boolean; token?: string }>('/auth/password', {
        current_password: user?.has_password ? currentPassword : undefined,
        new_password: newPassword,
      });
      if (res?.token) setToken(res.token);
      try {
        const activeToken = res?.token || localStorage.getItem('auth_token') || '';
        if (user?.email && activeToken) {
          await rememberCredential(user.email, newPassword, activeToken, { ...user, has_password: true }, false);
        }
      } catch {}
      await refreshStore();
      setCurrentPassword('');
      setNewPassword('');
      setRepeatPassword('');
      setShowPasswordModal(false);
      toast.success(t('settings.passwordSaved'));
    } catch (err: any) {
      const unreachable = err?.name === 'ApiError' && (err?.offline || !err?.status);
      if (unreachable) {
        try {
          const token = localStorage.getItem('auth_token') || `offline_jwt_${btoa(JSON.stringify({ id: user?.id || 1, role: user?.role || 'admin', email: user?.email || 'admin@store.local', offline: true }))}`;
          const updatedUser = { ...(user || {}), has_password: true };
          await rememberCredential(user?.email || 'admin@store.local', newPassword, token, updatedUser, false);
          const currentSession = readSession();
          if (currentSession) {
            writeSession({ ...currentSession, user: updatedUser });
          } else {
            localStorage.setItem('auth_user', JSON.stringify(updatedUser));
          }
          setCurrentPassword('');
          setNewPassword('');
          setRepeatPassword('');
          setShowPasswordModal(false);
          toast.success(t('settings.passwordSaved'));
          return;
        } catch {}
      }
      toast.error(err.message || 'Erreur lors de la mise à jour du mot de passe.');
    } finally {
      setChangingPassword(false);
    }
  }

  async function handlePinUpdate(e: React.FormEvent) {
    e.preventDefault();

    const trimmed = customPin.trim();

    // The admin's PIN is one credential with two jobs: it signs them in, and it
    // unlocks protected actions. Store it in both places or the two drift apart
    // and the gate starts rejecting the PIN the admin just set.
    if (trimmed) {
      const check = validatePin(trimmed);
      if (!check.ok) {
        toast.error(t(pinRejectionKey(check.reason)));
        return;
      }
    }

    setSavingPin(true);
    try {
      const res = await api.post<{ ok?: boolean; token?: string }>('/auth/pin', { pin: trimmed || null });
      if (res?.token) setToken(res.token);

      if (trimmed) {
        const local = await setAdminPin(trimmed);
        if (!local.ok && local.reason !== 'unsupported') {
          toast.error(t('adminPin.tooSimple'));
        }
        try {
          const activeToken = res?.token || localStorage.getItem('auth_token') || '';
          if (user?.email && activeToken) {
            await rememberCredential(user.email, trimmed, activeToken, { ...user, has_pin: true }, true);
          }
        } catch {}
      } else {
        clearAdminPin();
      }

      await refreshStore();
      setShowPinModal(false);
      setCustomPin('');
      toast.success(t('settings.pinSaved'));
    } catch (err: any) {
      const unreachable = err?.name === 'ApiError' && (err?.offline || !err?.status);
      if (unreachable) {
        try {
          if (trimmed) {
            await setAdminPin(trimmed);
          } else {
            clearAdminPin();
          }
          const token = localStorage.getItem('auth_token') || `offline_jwt_${btoa(JSON.stringify({ id: user?.id || 1, role: user?.role || 'admin', email: user?.email || 'admin@store.local', offline: true }))}`;
          const updatedUser = { ...(user || {}), has_pin: Boolean(trimmed) };
          if (trimmed) {
            await rememberCredential(user?.email || 'admin@store.local', trimmed, token, updatedUser, true);
          }
          const currentSession = readSession();
          if (currentSession) {
            writeSession({ ...currentSession, user: updatedUser });
          } else {
            localStorage.setItem('auth_user', JSON.stringify(updatedUser));
          }
          setShowPinModal(false);
          setCustomPin('');
          toast.success(t('settings.pinSaved'));
          return;
        } catch {}
      }
      toast.error(err.message || 'Erreur lors de la mise à jour du PIN.');
    } finally {
      setSavingPin(false);
    }
  }

  async function handleLogout() {
    const ok = await confirm({
      title: t('common.signOut'),
      // The old copy promised "you stay in guest mode, nothing is lost", which
      // described the bug: sign-out returned an admin session instead of ending
      // one. It now says what actually happens — the session ends, the data does
      // not.
      message:
        'Voulez-vous fermer cette session ? Votre boutique, vos produits et vos ventes restent sur cet appareil.',
      confirmLabel: t('common.signOut'),
      destructive: true,
    });
    if (ok) {
      logout();
      navigate('/login', { replace: true });
    }
  }

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 px-4 sm:px-5 py-3.5 border-b border-black/5">
        <User size={16} className="text-ink/40 shrink-0" />
        <h2 className="font-display font-bold text-sm min-w-0 truncate">{t('settings.accountSection')}</h2>
        <span className="ml-auto text-xs font-semibold px-2.5 py-0.5 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 truncate max-w-[45%]">
          {isGuest ? t('settings.guestModeTitle') : user?.name}
        </span>
      </div>

      <div className="p-4 sm:p-5 space-y-4">
        {/* Guest Mode Status Banner */}
        {isGuest ? (
          <div className="p-4 rounded-2xl bg-amber-50/80 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/40 space-y-2">
            <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200 text-xs font-bold">
              <Sparkles size={16} className="text-amber-600 dark:text-amber-400 shrink-0" />
              <span>{t('settings.guestModeTitle')}</span>
            </div>
            <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed">
              {t('settings.guestModeDesc')}
            </p>
          </div>
        ) : (
          <div className="p-4 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center font-bold text-sm shadow-xs">
                {user?.name?.slice(0, 2).toUpperCase() || 'AD'}
              </div>
              <div>
                <h3 className="text-xs font-bold text-ink-900 dark:text-ink-50">{user?.name}</h3>
                <p className="text-[11px] text-stone-500 font-medium">{user?.email}</p>
                <div className="flex flex-wrap items-center gap-2 mt-1">
                  <span className="badge text-[10px] py-0 bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                    {user?.has_password ? t('settings.hasPasswordBadge') : t('settings.noPasswordBadge')}
                  </span>
                  <span className="badge text-[10px] py-0 bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300">
                    {user?.has_pin ? t('settings.hasPinBadge') : t('settings.noPinBadge')}
                  </span>
                  <span className="badge text-[10px] py-0 bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300">
                    {user?.has_google ? t('google.linkedBadge') : t('google.notLinkedBadge')}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 sm:pt-0 border-t sm:border-t-0 border-emerald-200/40">
              <button
                type="button"
                onClick={() => setShowPasswordModal(true)}
                className="btn-secondary text-xs !py-1.5 px-3 rounded-full"
              >
                <KeyRound size={13} />
                <span>{user?.has_password ? t('settings.changePassword') : t('settings.setPassword')}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowPinModal(true)}
                className="btn-secondary text-xs !py-1.5 px-3 rounded-full"
              >
                <Lock size={13} />
                <span>PIN</span>
              </button>
            </div>
          </div>
        )}

        {/* Claim / Register Form for Guest Mode */}
        {isGuest && (
          <form onSubmit={handleClaimSubmit} className="space-y-3.5 pt-2">
            <div>
              <h3 className="text-xs font-bold text-ink-900 dark:text-ink-50">
                {t('settings.createAccount')}
              </h3>
              <p className="text-[11px] text-stone-500 mt-0.5">
                {t('settings.createAccountDesc')}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">{t('settings.adminName')} *</label>
                <input
                  type="text"
                  required
                  placeholder="Ex: Rostand"
                  value={adminName}
                  onChange={(e) => setAdminName(e.target.value)}
                  className="input text-xs"
                />
              </div>

              <div>
                <label className="label">{t('settings.adminEmail')}</label>
                <input
                  type="text"
                  placeholder="Ex: admin@store.com"
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  className="input text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">{t('settings.optionalPassword')}</label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Optionnel (min. 6 caractères)"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="input text-xs pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600"
                  >
                    {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
                <p className="text-[10px] text-stone-400 mt-1">{t('settings.optionalPasswordHint')}</p>
              </div>

              <div>
                <label className="label">{t('settings.optionalPin')}</label>
                <input
                  type="password"
                  maxLength={8}
                  inputMode="numeric"
                  placeholder="Ex: 8317 (Optionnel)"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  className="input text-xs font-mono"
                />
                <p className="text-[10px] text-stone-400 mt-1">{t('settings.optionalPinHint')}</p>
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={savingAccount || !adminName.trim()}
                className="btn-primary w-full sm:w-auto text-xs"
              >
                {savingAccount ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                <span>{savingAccount ? t('common.saving') : t('settings.registerAccountBtn')}</span>
              </button>
            </div>
          </form>
        )}

        {/* Google Account Linking */}
        {!isGuest && (
          <div className="inset-well p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-bold text-ink-900 dark:text-ink-50">
                {user?.has_google ? t('google.linkedBadge') : t('google.linkAccount')}
              </div>
              <p className="text-[11px] text-stone-500 mt-0.5 leading-relaxed">
                {t('google.manageHint')}
              </p>
            </div>
            <div className="shrink-0 sm:w-56">
              {user?.has_google ? (
                <button
                  type="button"
                  onClick={async () => {
                    if (!user?.has_password && !user?.has_pin) {
                      toast.error(t('google.unlinkNeedBackup'));
                      return;
                    }
                    const ok = await confirm({
                      title: t('google.unlinkTitle'),
                      message: t('google.unlinkBody'),
                      confirmLabel: t('google.unlinkAccount'),
                      destructive: true,
                    });
                    if (!ok) return;
                    try {
                      await unlinkGoogleAccount();
                      toast.success(t('google.unlinkedToast'));
                    } catch (err: any) {
                      toast.error(err?.message || t('google.authFailed'));
                    }
                  }}
                  className="btn-secondary w-full text-xs !py-1.5 px-3 rounded-full"
                >
                  {t('google.unlinkAccount')}
                </button>
              ) : (
                <GoogleSignInButton
                  compact
                  labelKey="google.linkAccount"
                  text="continue_with"
                  onCredential={async (idToken) => {
                    try {
                      await linkGoogleAccount(idToken);
                      toast.success(t('google.linkedToast'));
                    } catch (err: any) {
                      toast.error(err?.message || t('google.authFailed'));
                    }
                  }}
                  onError={(msg) => toast.error(msg)}
                />
              )}
            </div>
          </div>
        )}

        {/* Admin PIN — the credential that guards this screen and everything like it. */}
        <AdminPinStatus onSetPin={() => setShowPinModal(true)} />

        {/* Action Buttons: Sign out / Switch Account */}
        <div className="pt-3 border-t border-black/5 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => navigate('/login')}
            className="text-xs text-stone-600 dark:text-stone-400 hover:text-stone-900 font-semibold flex items-center gap-1.5"
          >
            <User size={13} />
            <span>{t('settings.switchAccount')}</span>
          </button>

          {/* Guests can sign out too: guest mode is a session they chose, not a
              floor the app falls back to. */}
          <button
            type="button"
            onClick={handleLogout}
            className="text-xs text-rose-600 dark:text-rose-400 hover:underline font-semibold flex items-center gap-1"
            data-testid="admin-logout"
          >
            <LogOut size={13} />
            <span>{t('common.signOut')}</span>
          </button>
        </div>
      </div>

      {/* Password Modal */}
      {showPasswordModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 animate-fade-in">
          <div className="w-full max-w-sm card p-5 space-y-4 bg-white dark:bg-stone-900 shadow-xl border border-stone-200 dark:border-stone-800 animate-pop-in">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-sm text-ink-900 dark:text-ink-50">
                {user?.has_password ? t('settings.changePassword') : t('settings.setPassword')}
              </h3>
              <button
                type="button"
                onClick={() => setShowPasswordModal(false)}
                className="text-stone-400 hover:text-stone-600 text-xs font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handlePasswordUpdate} className="space-y-3">
              {user?.has_password && (
                <div>
                  <label className="label text-xs">{t('settings.currentPassword')}</label>
                  <input
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="input text-xs"
                  />
                </div>
              )}

              <div>
                <label className="label text-xs">{t('staff.newPassword')}</label>
                <input
                  type="password"
                  required
                  placeholder="Min. 6 caractères"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="input text-xs"
                />
              </div>

              <div>
                <label className="label text-xs">{t('settings.repeatPassword')}</label>
                <input
                  type="password"
                  required
                  value={repeatPassword}
                  onChange={(e) => setRepeatPassword(e.target.value)}
                  className="input text-xs"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowPasswordModal(false)}
                  className="btn-secondary flex-1 text-xs"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={changingPassword || newPassword.length < 6}
                  className="btn-primary flex-1 text-xs"
                >
                  {changingPassword ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                  <span>{t('common.save')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* PIN Modal */}
      {showPinModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 animate-fade-in">
          <div className="w-full max-w-xs card p-5 space-y-4 bg-white dark:bg-stone-900 shadow-xl border border-stone-200 dark:border-stone-800 animate-pop-in">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-sm text-ink-900 dark:text-ink-50">
                {t('settings.pinTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setShowPinModal(false)}
                className="text-stone-400 hover:text-stone-600 text-xs font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handlePinUpdate} className="space-y-3">
              <div>
                <label className="label text-xs">Code PIN (4 à 8 chiffres)</label>
                <input
                  type="password"
                  maxLength={8}
                  inputMode="numeric"
                  placeholder="Ex: 8317 (Laissez vide pour supprimer)"
                  value={customPin}
                  onChange={(e) => setCustomPin(e.target.value)}
                  className="input text-xs font-mono text-center tracking-widest"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowPinModal(false)}
                  className="btn-secondary flex-1 text-xs"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={savingPin}
                  className="btn-primary flex-1 text-xs"
                >
                  {savingPin ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                  <span>{t('settings.savePin')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Admin PIN status.
 *
 * Shows whether the shop's protected actions are actually protected. A device
 * with no PIN is not broken — it just has nothing standing between a passer-by
 * and the backup/restore screen, which is worth saying out loud.
 */
function AdminPinStatus({ onSetPin }: { onSetPin: () => void }) {
  const t = useT();
  const configured = isAdminPinSet();
  const updatedAt = adminPinUpdatedAt();

  if (!configured) return <AdminPinNotSetBanner onSetPin={onSetPin} />;

  return (
    <div className="p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/60 dark:border-emerald-800/40 flex items-center gap-2.5">
      <ShieldCheck size={16} className="text-emerald-600 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-bold text-emerald-900 dark:text-emerald-200">Admin PIN active</p>
        <p className="text-[11px] text-stone-600 dark:text-stone-300 mt-0.5">
          Settings, staff, backups and security ask for it.
          {updatedAt ? ` Last changed ${new Date(updatedAt).toLocaleDateString()}.` : ''}
        </p>
      </div>
      <button type="button" onClick={onSetPin} className="btn-secondary text-[11px] !py-1.5 !px-3 shrink-0">
        {t('adminPin.setPin')}
      </button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 1b. Multi-Store Management                                                 */
/* -------------------------------------------------------------------------- */

function MyStoresSection({
  store,
  stores,
  createStore,
  switchStore,
  toast,
}: {
  store: StoreProfile | null;
  stores: { id: number; name: string; currency: string; role: 'admin' | 'manager'; status?: string; is_current: boolean }[];
  createStore: (data: { name: string; currency: string; phone?: string; address?: string }) => Promise<void>;
  switchStore: (storeId: number) => Promise<void>;
  toast: ReturnType<typeof useToast>;
}) {
  const t = useT();
  const [createOpen, setCreateOpen] = useState(false);
  const [switchingId, setSwitchingId] = useState<number | null>(null);

  async function handleSwitch(storeId: number, storeName: string) {
    setSwitchingId(storeId);
    try {
      await switchStore(storeId);
      toast.success(t('stores.switchedToast', { name: storeName }));
    } catch (err: any) {
      if (typeof err?.message === 'string' && err.message.startsWith('PENDING_SYNC:')) {
        toast.error(t('stores.pendingSyncBlocked', { count: err.message.split(':')[1] || '1' }));
      } else {
        toast.error(err?.message || t('stores.switchFailed'));
      }
    } finally {
      setSwitchingId(null);
    }
  }

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-4 sm:px-5 py-3.5 border-b border-black/5">
        <div className="flex items-center gap-2 min-w-0">
          <Store size={16} className="text-ink/40 shrink-0" />
          <h2 className="font-display font-bold text-sm truncate">{t('stores.myStores')}</h2>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="btn-secondary text-xs !py-1.5 !px-3 rounded-full shrink-0"
        >
          <Plus size={13} />
          <span>{t('stores.newStore')}</span>
        </button>
      </div>

      <div className="p-4 sm:p-5 space-y-3">
        <p className="text-xs text-stone-500">{t('stores.myStoresSubtitle')}</p>

        <div className="space-y-2">
          {(stores.length > 0
            ? stores
            : store?.id
              ? [{ id: store.id, name: store.name || 'MAGIDA', currency: store.currency, role: 'admin' as const, is_current: true }]
              : []
          ).map((item) => {
            const current = item.is_current || item.id === store?.id;
            const suspended = item.status === 'suspended';
            return (
              <div
                key={item.id}
                className="inset-well p-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">
                      {item.name}
                    </span>
                    {current && (
                      <span className="badge text-[10px] py-0 bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                        {t('stores.currentBadge')}
                      </span>
                    )}
                    {suspended && (
                      <span className="badge text-[10px] py-0 bg-rose-100 text-rose-700 dark:bg-rose-900/60 dark:text-rose-200">
                        {t('stores.suspendedBadge')}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-stone-500 mt-0.5">
                    {t(roleLabelKey(item.role))} · {item.currency}
                  </div>
                </div>
                {!current && (
                  <button
                    type="button"
                    disabled={switchingId !== null || suspended}
                    onClick={() => handleSwitch(item.id, item.name)}
                    className="btn-secondary text-xs !py-1.5 !px-3 rounded-full shrink-0"
                  >
                    {switchingId === item.id && <Loader2 size={12} className="animate-spin" />}
                    <span>{t('stores.openStore')}</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <GoogleCreateStoreModal
        open={createOpen}
        mode="new_store"
        onClose={() => setCreateOpen(false)}
        onSubmit={async (data) => {
          await createStore({
            name: data.store_name,
            currency: data.currency,
            phone: data.phone,
            address: data.address,
          });
          setCreateOpen(false);
        }}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Device & Network Server Connection                                     */
/* -------------------------------------------------------------------------- */

function NetworkConnectionSection({ toast }: { toast: ReturnType<typeof useToast> }) {
  const t = useT();
  const navigate = useNavigate();

  const [currentUrl, setCurrentUrl] = useState(() => getSavedServerUrl() || getApiBase());
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<'idle' | 'ok' | 'fail'>('idle');
  const [discovering, setDiscovering] = useState(false);

  async function handleTest() {
    const base = normalizeServerUrl(currentUrl);
    if (!base) {
      setTestResult('fail');
      toast.error('URL invalide.');
      return;
    }
    setTesting(true);
    setTestResult('idle');
    const ok = await testServerUrl(base);
    setTesting(false);
    setTestResult(ok ? 'ok' : 'fail');
    if (ok) {
      setServerUrl(base);
      toast.success(t('settings.connectedTo', { url: base }));
    } else {
      toast.error(t('settings.notConnected'));
    }
  }

  async function handleDiscover() {
    setDiscovering(true);
    try {
      const hubs = await discoverLocalHubs();
      if (hubs.length > 0) {
        setCurrentUrl(hubs[0].url);
        setServerUrl(hubs[0].url);
        setTestResult('ok');
        toast.success(`Hub détecté : ${hubs[0].store_name} (${hubs[0].url})`);
      } else {
        toast.info('Aucun hub Magida détecté sur ce sous-réseau Wi-Fi.');
      }
    } catch {
      toast.error('Échec de la détection réseau.');
    } finally {
      setDiscovering(false);
    }
  }

  function handleSaveUrl() {
    const base = normalizeServerUrl(currentUrl);
    if (base) {
      setServerUrl(base);
      setCurrentUrl(base);
      toast.success('Adresse du serveur enregistrée.');
    } else {
      toast.error('URL invalide.');
    }
  }

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 px-4 sm:px-5 py-3.5 border-b border-black/5">
        <Wifi size={16} className="text-ink/40" />
        <h2 className="font-display font-bold text-sm">{t('settings.networkSection')}</h2>
        <span className="ml-auto text-[11px] text-ink/40">{t('settings.networkDesc')}</span>
      </div>

      <div className="p-4 sm:p-5 space-y-4">
        <div>
          <label className="label">{t('settings.serverUrl')}</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={currentUrl}
              onChange={(e) => {
                setCurrentUrl(e.target.value);
                setTestResult('idle');
              }}
              placeholder="Ex: http://192.168.1.50:4000/api ou /api"
              className="input font-mono text-xs flex-1"
            />
            <button
              type="button"
              onClick={handleSaveUrl}
              className="btn-secondary text-xs px-3 rounded-full shrink-0"
            >
              <Save size={13} />
              <span>{t('common.save')}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing}
            className="btn-secondary text-xs !py-1.5 px-3 rounded-full"
          >
            {testing ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            <span>{testing ? 'Test en cours...' : t('settings.testConnection')}</span>
          </button>

          <button
            type="button"
            onClick={handleDiscover}
            disabled={discovering}
            className="btn-secondary text-xs !py-1.5 px-3 rounded-full"
          >
            {discovering ? <Loader2 size={13} className="animate-spin" /> : <Wifi size={13} />}
            <span>{discovering ? 'Recherche LAN...' : t('settings.discoverHub')}</span>
          </button>

          <button
            type="button"
            onClick={() => navigate('/admin/connection')}
            className="text-xs font-semibold text-royal-600 dark:text-royal-400 hover:underline ml-auto flex items-center gap-1"
          >
            <Smartphone size={13} />
            <span>{t('settings.manageDevices')}</span>
            <ExternalLink size={11} />
          </button>
        </div>

        {testResult === 'ok' && (
          <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center gap-2">
            <CheckCircle2 size={15} />
            <span>Connexion établie avec succès avec le serveur Magida.</span>
          </div>
        )}

        {testResult === 'fail' && (
          <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-2">
            <AlertCircle size={15} />
            <span>{t('settings.notConnected')}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Store Profile Form                                                      */
/* -------------------------------------------------------------------------- */

function StoreForm({
  store,
  onSaved,
  toast,
}: {
  store: StoreProfile | null;
  onSaved: () => Promise<void> | void;
  toast: ReturnType<typeof useToast>;
}) {
  const t = useT();
  const [form, setForm] = useState({
    name: '',
    address: '',
    phone: '',
    email: '',
    currency: 'XAF',
    receipt_footer: '',
    momo_number: '',
    om_number: '',
    logo_url: '',
  });
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!store) return;
    setForm({
      name: store.name ?? '',
      address: store.address ?? '',
      phone: store.phone ?? '',
      email: store.email ?? '',
      currency: store.currency ?? 'XAF',
      receipt_footer: store.receipt_footer ?? '',
      momo_number: store.momo_number ?? '',
      om_number: store.om_number ?? '',
      logo_url: store.logo_url ?? '',
    });
    setDirty(false);
  }, [store]);

  function update(key: keyof typeof form, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
    setDirty(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) {
      toast.error(t('settings.nameRequired'));
      return;
    }
    const payload = {
      name: form.name.trim(),
      address: form.address.trim() || null,
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      currency: form.currency,
      receipt_footer: form.receipt_footer.trim() || null,
      momo_number: form.momo_number.trim() || null,
      om_number: form.om_number.trim() || null,
      logo_url: form.logo_url.trim() || null,
    };
    setSaving(true);
    try {
      try {
        await api.put('/auth/store', payload);
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        // Persist store profile locally & queue for Hub sync on reconnect
        const nextStore = { ...(store || { id: 1 }), ...payload };
        localStorage.setItem('auth_store', JSON.stringify(nextStore));
        await setJsonMeta(META.storeProfile, nextStore);
        await queueOutboxAction('store', 'update', payload);
      }
      // Currency is formatted everywhere from this one value.
      setCurrency(form.currency);
      await onSaved();
      setDirty(false);
      toast.success(t('settings.storeSaved'));
    } catch (err: any) {
      toast.error(err?.message || t('common.retry'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="card overflow-hidden">
      <div className="flex items-center gap-2 px-4 sm:px-5 py-3.5 border-b border-black/5">
        <Store size={16} className="text-ink/40" />
        <h2 className="font-display font-bold text-sm">{t('settings.storeDetails')}</h2>
        <span className="ml-auto text-[11px] text-ink/40">{t('settings.onEveryReceipt')}</span>
      </div>

      <div className="p-4 sm:p-5 space-y-3.5">
        <ImageUploader
          value={form.logo_url}
          onChange={(url) => update('logo_url', url || '')}
          label={t('settings.logoLabel')}
        />
        <div>
          <label className="label">{t('settings.storeName')}</label>
          <input className="input" value={form.name} onChange={(e) => update('name', e.target.value)} />
        </div>
        <div>
          <label className="label">{t('settings.address')}</label>
          <input
            className="input"
            value={form.address}
            onChange={(e) => update('address', e.target.value)}
            placeholder={t('settings.addressPlaceholder')}
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label">{t('settings.phone')}</label>
            <input
              className="input"
              inputMode="tel"
              value={form.phone}
              onChange={(e) => update('phone', e.target.value)}
              placeholder="+237 6 XX XX XX XX"
            />
          </div>
          <div>
            <label className="label">{t('settings.email')}</label>
            <input
              className="input"
              type="email"
              inputMode="email"
              value={form.email}
              onChange={(e) => update('email', e.target.value)}
            />
          </div>
        </div>
        <div>
          <label className="label flex items-center gap-1.5">
            <Globe size={12} /> {t('settings.currency')}
          </label>
          <select className="input" value={form.currency} onChange={(e) => update('currency', e.target.value)}>
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <p className="text-xs text-ink/40 mt-1">
            {t('settings.currencyHint')}
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-black/5">
          <div>
            <label className="label text-amber-700 font-semibold flex items-center gap-1">
              MTN MoMo Code / Marchand
            </label>
            <input
              className="input border-amber-200 focus:border-amber-500"
              inputMode="numeric"
              value={form.momo_number}
              onChange={(e) => update('momo_number', e.target.value)}
              placeholder="Ex: 670 00 00 00"
            />
          </div>
          <div>
            <label className="label text-orange-700 font-semibold flex items-center gap-1">
              Orange Money Code / Marchand
            </label>
            <input
              className="input border-orange-200 focus:border-orange-500"
              inputMode="numeric"
              value={form.om_number}
              onChange={(e) => update('om_number', e.target.value)}
              placeholder="Ex: 690 00 00 00"
            />
          </div>
        </div>
        <div>
          <label className="label">{t('settings.receiptFooter')}</label>
          <textarea
            className="input min-h-[72px] resize-y"
            value={form.receipt_footer}
            onChange={(e) => update('receipt_footer', e.target.value)}
            placeholder={t('receipt.thankYou')}
          />
        </div>
      </div>

      <div className="border-t border-black/5 p-4 flex justify-end">
        <button type="submit" disabled={saving || !dirty} className="btn-primary w-full sm:w-auto sm:min-w-[160px]">
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
          {saving ? t('common.saving') : dirty ? t('settings.saveChanges') : t('settings.saved')}
        </button>
      </div>
    </form>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. Live Receipt Preview                                                    */
/* -------------------------------------------------------------------------- */

function ReceiptPreview() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="card overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-4 sm:px-5 py-3.5 text-left active:bg-black/[0.02]"
      >
        <Printer size={16} className="text-ink/40" />
        <h2 className="font-display font-bold text-sm">{t('settings.receiptPreview')}</h2>
        <span className="ml-auto text-xs font-semibold text-royal-600">{open ? t('settings.hide') : t('settings.show')}</span>
      </button>
      {open && (
        <div className="border-t border-black/5 p-5 bg-paper flex justify-center">
          <div className="bg-white rounded-xl shadow-card p-4 w-full max-w-[300px]">
            <ReceiptSheet receipt={SAMPLE_RECEIPT} />
          </div>
        </div>
      )}
    </div>
  );
}
