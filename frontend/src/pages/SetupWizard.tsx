import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Store,
  Users,
  CheckCircle2,
  ArrowRight,
  ArrowLeft,
  Plus,
  Trash2,
  Loader2,
  ShieldCheck,
  Sparkles,
  LogIn,
} from 'lucide-react';
import { api, hasRealAuthToken, setToken, shouldFallBackOffline } from '../lib/api';
import { useAuth, type AuthUser, type StoreProfile } from '../lib/auth';
import { setupOfflineStoreAndUsers, rememberCredential, cacheStaffList } from '../lib/offlineAuth';
import { setAdminPin, validatePin, type PinRejection } from '../lib/adminPin';
import { CanvasField } from '../components/ui/Surface';
import { LanguageToggle } from '../components/LanguageCard';
import { useT } from '../lib/i18n';

interface StaffDraft {
  name: string;
  role: 'seller' | 'manager';
  pin: string;
}

/**
 * Store setup.
 *
 * Two things changed from the original four-step wizard, and both come from the
 * same observation: nothing was real until the very last screen, so a person who
 * closed the app on step 3 had nothing to show for the five minutes they spent.
 *
 *   1. The store is created the moment its name is entered. Everything after
 *      that is refinement of a shop that already exists.
 *   2. The owner no longer sets a password. They set an Admin PIN instead —
 *      one credential, used only where it earns its keep (settings, staff,
 *      backups, security), and never asked of a cashier.
 *
 * The steps themselves are otherwise the flow that was already there.
 */
export default function SetupWizard() {
  const navigate = useNavigate();
  const { user, offlineSession, refreshStore, checkSetupStatus, adoptSession } = useAuth();
  const t = useT();

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [storeCreated, setStoreCreated] = useState(false);
  const [createdOffline, setCreatedOffline] = useState(false);
  const [alreadyConfigured, setAlreadyConfigured] = useState(false);
  const setupTokenRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .get<{ setup_completed?: boolean }>('/setup/status', { timeout: 4000, noRetry: true })
      .then((res) => {
        if (!active) return;
        const hasAdminSession = user?.role === 'admin' && !offlineSession && hasRealAuthToken();
        if (res?.setup_completed === true && !hasAdminSession) {
          setAlreadyConfigured(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [user?.role, offlineSession]);

  // Step 1: Store
  const [storeName, setStoreName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [currency, setCurrency] = useState('XAF');
  const [receiptFooter, setReceiptFooter] = useState('Merci pour votre visite !');

  // Step 2: Owner identity + Admin PIN. No password.
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [adminPin, setAdminPinValue] = useState('');
  const [adminPinRepeat, setAdminPinRepeat] = useState('');

  // Step 3: Staff
  const [staffList, setStaffList] = useState<StaffDraft[]>([
    { name: 'Caisse 1', role: 'seller', pin: '1234' },
  ]);

  const addStaffRow = () => {
    setStaffList((prev) => [...prev, { name: `Caisse ${prev.length + 1}`, role: 'seller', pin: '1234' }]);
  };

  const removeStaffRow = (index: number) => {
    setStaffList((prev) => prev.filter((_, i) => i !== index));
  };

  const updateStaffRow = (index: number, field: keyof StaffDraft, value: string) => {
    setStaffList((prev) => prev.map((item, i) => (i === index ? { ...item, [field]: value } : item)));
  };

  function pinErrorMessage(reason: PinRejection): string {
    switch (reason) {
      case 'too-short':
        return t('adminPin.tooShort');
      case 'too-long':
        return t('adminPin.tooLong');
      case 'not-numeric':
        return t('adminPin.notNumeric');
      case 'too-simple':
        return t('adminPin.tooSimple');
    }
  }

  /**
   * Build the payload the hub and the offline initializer both accept.
   *
   * `owner.password` is deliberately absent: an owner who never chose one must
   * not silently get a well-known default they cannot discover and an attacker
   * can guess. The backend treats a missing password as a passwordless admin.
   */
  function buildPayload(staff: StaffDraft[]) {
    return {
      store: {
        name: storeName.trim() || 'My Supermarket',
        phone: phone.trim() || null,
        address: address.trim() || null,
        currency: currency.trim() || 'XAF',
        receipt_footer: receiptFooter.trim() || null,
      },
      owner: {
        name: ownerName.trim() || 'Store Owner',
        email: ownerEmail.trim() || 'admin@store.local',
        pin: adminPin.trim() || undefined,
      },
      staff,
    };
  }

  /**
   * Persist the store, then move on. Called on leaving step 1 so the shop exists
   * from that point forward, and again at the end once staff are known — the
   * backend upserts, so running it twice is not a second store.
   */
  async function commitStore(staff: StaffDraft[]): Promise<boolean> {
    const payload = buildPayload(staff);

    // Ensure any token minted earlier in this setup flow is still attached,
    // even if a concurrent background request failed or storage was slow.
    if (setupTokenRef.current && !hasRealAuthToken()) {
      setToken(setupTokenRef.current);
    }

    try {
      const res = await api.post<{ ok: boolean; token: string; user: AuthUser; store: StoreProfile }>(
        '/setup/init',
        payload,
        { timeout: 25000 }
      );
      if (res.ok && res.token) {
        setupTokenRef.current = res.token;
        setCreatedOffline(false);
        setAlreadyConfigured(false);
        setToken(res.token);
        adoptSession(res.user, res.store);
        await checkSetupStatus();
        await refreshStore();
        if (staff.length > 0) {
          api
            .get<{ staff: AuthUser[] }>('/devices/staff-list', { timeout: 5000 })
            .then((r) => {
              if (Array.isArray(r?.staff)) return cacheStaffList(r.staff);
            })
            .catch(() => {});
        }
        setStoreCreated(true);
        return true;
      }
    } catch (networkErr: any) {
      // No hub is the normal case for a phone-only shop, and so is a static host
      // answering /api/* with a 404 — both mean "set the store up locally".
      // A hub that reached us and said no (403 "already configured", 401) is
      // different: silently building a divergent local store on top of a real
      // one is how a shop ends up with two versions of itself.
      if (!shouldFallBackOffline(networkErr)) {
        if (networkErr?.status === 403) {
          setAlreadyConfigured(true);
        }
        setError(networkErr.message || 'The store server rejected this setup.');
        return false;
      }
    }

    const offlineRes = await setupOfflineStoreAndUsers({
      ...payload,
      // The offline initializer still takes a password field; an empty string
      // means "no password", matching the passwordless server path.
      owner: { ...payload.owner, password: '' },
    });
    if (offlineRes.ok && offlineRes.token) {
      setCreatedOffline(true);
      setToken(offlineRes.token);
      adoptSession(offlineRes.user, offlineRes.store, { offline: true });
      await checkSetupStatus();
      setStoreCreated(true);
      return true;
    }

    setError('Setup failed. Please try again.');
    return false;
  }

  async function handleCreateStore() {
    if (!storeName.trim()) return;
    setLoading(true);
    setError(null);
    try {
      // No staff yet — the backend seeds its presets, and step 3 replaces them.
      const ok = await commitStore([]);
      if (ok) setStep(2);
    } catch (err: any) {
      setError(err.message || 'Setup initialization error');
    } finally {
      setLoading(false);
    }
  }

  async function handleSavePin(skip = false) {
    setError(null);

    if (!skip) {
      if (adminPin.trim() !== adminPinRepeat.trim()) {
        setError(t('adminPin.mismatch'));
        return;
      }
      const check = validatePin(adminPin.trim());
      if (!check.ok) {
        setError(pinErrorMessage(check.reason));
        return;
      }

      setLoading(true);
      try {
        const saved = await setAdminPin(adminPin.trim());
        if (!saved.ok && saved.reason !== 'unsupported') {
          setError(pinErrorMessage(saved.reason as PinRejection));
          return;
        }
        // Mirror it onto the account so the same PIN also signs the owner in,
        // and store the rotated bearer token issued after the credential change.
        let pinRes: { ok?: boolean; token?: string; user?: AuthUser } | null = null;
        if (!createdOffline) {
          if (setupTokenRef.current && !hasRealAuthToken()) {
            setToken(setupTokenRef.current);
          }
          pinRes = await api
            .post<{ ok?: boolean; token?: string; user?: AuthUser }>(
              '/auth/pin',
              { pin: adminPin.trim() },
              { timeout: 15000 }
            )
            .catch(() => null);
          if (pinRes?.token) {
            setupTokenRef.current = pinRes.token;
            setToken(pinRes.token);
            if (pinRes.user) {
              adoptSession(pinRes.user);
            }
          }
        }

        // Cache offline PIN verifier immediately so the owner cannot be locked
        // out even if setup completes offline or closes before step 3.
        const resolvedEmail = ownerEmail.trim().toLowerCase() || 'admin@store.local';
        const resolvedToken = pinRes?.token || localStorage.getItem('auth_token') || '';
        await rememberCredential(
          resolvedEmail,
          adminPin.trim(),
          resolvedToken,
          {
            id: 1,
            store_id: 1,
            role: 'admin',
            name: ownerName.trim() || 'Store Owner',
            email: resolvedEmail,
            max_discount_percent: 100,
            has_pin: true,
            has_password: false,
          },
          true
        ).catch(() => {});
      } finally {
        setLoading(false);
      }
    }

    setStep(3);
  }

  async function handleFinishSetup() {
    setLoading(true);
    setError(null);
    try {
      // Cashiers are created without a PIN — they open the till by tapping their
      // name. Sending the placeholder the row started with would create the very
      // credential the model says they should not need.
      const staff = staffList
        .filter((s) => s.name.trim().length > 0)
        .map((s) => (s.role === 'seller' ? { ...s, pin: '' } : s));

      if (createdOffline) {
        const payload = buildPayload(staff);
        const offlineRes = await setupOfflineStoreAndUsers({
          ...payload,
          owner: { ...payload.owner, password: '' },
        });
        if (offlineRes.ok && offlineRes.token) {
          setToken(offlineRes.token);
          adoptSession(offlineRes.user, offlineRes.store, { offline: true });
          await checkSetupStatus();
          setStoreCreated(true);
          setStep(4);
          return;
        }
        setError('Setup failed. Please try again.');
        return;
      }

      const ok = await commitStore(staff);
      if (ok) setStep(4);
    } catch (err: any) {
      setError(err.message || 'Setup initialization error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <CanvasField className="overflow-y-auto overscroll-contain">
      <div className="min-h-dvh flex flex-col items-center justify-center px-3 sm:px-4 py-6 sm:py-8 pt-safe pb-safe">
        {/* Top Floating Language Switcher */}
        <div className="w-full max-w-lg flex justify-end mb-3">
          <LanguageToggle />
        </div>

        <div className="w-full max-w-lg card p-4 xs:p-5 sm:p-8 animate-fade-in relative overflow-hidden">
          {/* Header Branding */}
          <div className="flex items-center justify-between gap-2 mb-5 sm:mb-6 pb-4 border-b border-stone-200/60 dark:border-stone-800">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shadow-sm shrink-0">
                <Store size={20} strokeWidth={2.2} />
              </div>
              <div className="min-w-0">
                <h1 className="section-title text-base truncate">Magida Setup</h1>
                <p className="meta-label truncate">First-time Store Configuration</p>
              </div>
            </div>
            <div className="badge badge-neutral text-xs shrink-0 whitespace-nowrap">Step {step} of 4</div>
          </div>

          {storeCreated && step < 4 && (
            <div className="mb-5 px-3.5 py-2.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/60 dark:border-emerald-800/40 flex items-center justify-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 text-center">
              <CheckCircle2 size={14} className="shrink-0" />
              <span className="min-w-0 break-words">
                {t('setup.storeCreated')} · {storeName}
              </span>
            </div>
          )}

          {step === 1 && alreadyConfigured && !storeCreated && !error && (
            <div className="mb-5 p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <span className="font-medium leading-relaxed">
                This store is already configured on the server. Sign in as an administrator to make changes.
              </span>
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="btn-secondary !min-h-[34px] !py-1.5 !px-3 text-xs shrink-0 whitespace-nowrap self-start sm:self-auto"
              >
                <LogIn size={13} />
                <span>Sign in</span>
              </button>
            </div>
          )}

          {error && (
            <div className="mb-5 p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200/60 dark:border-rose-800 text-rose-600 text-xs font-semibold animate-shake space-y-2.5">
              <p className="leading-relaxed">{error}</p>
              {alreadyConfigured && (
                <button
                  type="button"
                  onClick={() => navigate('/login')}
                  className="btn-secondary !min-h-[36px] !py-1.5 !px-3 text-xs bg-white dark:bg-stone-900 text-stone-800 dark:text-stone-100 border border-rose-200/70 dark:border-rose-800/70"
                >
                  <LogIn size={13} />
                  <span>Sign in as Administrator</span>
                </button>
              )}
            </div>
          )}

          {/* STEP 1: STORE PROFILE */}
          {step === 1 && (
            <div className="space-y-4 animate-scale-in">
              <div>
                <h2 className="section-title text-lg">Name Your Store</h2>
                <p className="meta-label mt-0.5">
                  Enter your supermarket name and details as they should appear on receipts.
                </p>
              </div>

              <div>
                <label className="label">Store Name *</label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="e.g. Supermarché Central"
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                  className="input"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="label">Phone Number</label>
                  <input
                    type="tel"
                    placeholder="e.g. +237 690 00 00 00"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="input"
                  />
                </div>
                <div>
                  <label className="label">Currency</label>
                  <select value={currency} onChange={(e) => setCurrency(e.target.value)} className="input">
                    <option value="XAF">FCFA (XAF)</option>
                    <option value="EUR">Euro (€)</option>
                    <option value="USD">Dollar ($)</option>
                    <option value="GNF">GNF</option>
                    <option value="CDF">CDF</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="label">Address / Location</label>
                <input
                  type="text"
                  placeholder="e.g. Akwa, Douala"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="input"
                />
              </div>

              <div>
                <label className="label">Receipt Tagline</label>
                <input
                  type="text"
                  placeholder="e.g. Merci pour votre visite !"
                  value={receiptFooter}
                  onChange={(e) => setReceiptFooter(e.target.value)}
                  className="input"
                />
              </div>

              <div>
                <label className="label">Owner / Manager Name</label>
                <input
                  type="text"
                  placeholder="e.g. Rostand"
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  className="input"
                />
              </div>

              <button
                type="button"
                disabled={!storeName.trim() || loading}
                onClick={handleCreateStore}
                className="pill-action w-full mt-4"
                data-testid="create-store"
              >
                {loading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                <span>Create My Store</span>
                {!loading && <ArrowRight size={14} />}
              </button>
            </div>
          )}

          {/* STEP 2: ADMIN PIN — no password anywhere in this flow */}
          {step === 2 && (
            <div className="space-y-4 animate-scale-in">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0">
                  <ShieldCheck size={19} strokeWidth={2.2} />
                </div>
                <div>
                  <h2 className="section-title text-lg">{t('setup.pinStepTitle')}</h2>
                  <p className="meta-label mt-0.5 leading-relaxed">{t('setup.pinStepDesc')}</p>
                </div>
              </div>

              <div>
                <label className="label">Email or Username (optional)</label>
                <input
                  type="text"
                  placeholder="e.g. owner@gmail.com"
                  value={ownerEmail}
                  onChange={(e) => setOwnerEmail(e.target.value)}
                  className="input"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="label">Admin PIN</label>
                  <input
                    type="password"
                    autoFocus
                    maxLength={8}
                    inputMode="numeric"
                    autoComplete="new-password"
                    placeholder="4–8 digits"
                    value={adminPin}
                    onChange={(e) => setAdminPinValue(e.target.value)}
                    className="input text-center font-mono tracking-[0.2em]"
                    data-testid="admin-pin"
                  />
                </div>
                <div>
                  <label className="label">{t('adminPin.confirm')}</label>
                  <input
                    type="password"
                    maxLength={8}
                    inputMode="numeric"
                    autoComplete="new-password"
                    placeholder="4–8 digits"
                    value={adminPinRepeat}
                    onChange={(e) => setAdminPinRepeat(e.target.value)}
                    className="input text-center font-mono tracking-[0.2em]"
                    data-testid="admin-pin-repeat"
                  />
                </div>
              </div>

              <div className="flex gap-2.5 pt-2">
                <button type="button" onClick={() => setStep(1)} className="btn-secondary shrink-0">
                  <ArrowLeft size={14} /> Back
                </button>
                <button
                  type="button"
                  disabled={loading || !adminPin.trim()}
                  onClick={() => handleSavePin(false)}
                  className="pill-action flex-1 min-w-0"
                  data-testid="save-admin-pin"
                >
                  {loading ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />}
                  <span>Continue to Staff</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => handleSavePin(true)}
                className="w-full text-xs text-stone-500 hover:text-stone-800 font-semibold py-1.5 text-center"
              >
                {t('setup.skipPin')}
              </button>
            </div>
          )}

          {/* STEP 3: STAFF CASHIERS */}
          {step === 3 && (
            <div className="space-y-4 animate-scale-in">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="section-title text-lg">Add Cashiers & Staff</h2>
                  <p className="meta-label mt-0.5 leading-relaxed">
                    Cashiers open the till by tapping their name — no PIN needed.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto sm:shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setStaffList([
                        { name: 'Manager 1', role: 'manager', pin: '2221' },
                        { name: 'Manager 2', role: 'manager', pin: '2222' },
                        { name: 'Vendeur 1', role: 'seller', pin: '3211' },
                        { name: 'Vendeur 2', role: 'seller', pin: '3212' },
                        { name: 'Vendeur 3', role: 'seller', pin: '3213' },
                        { name: 'Vendeur 4', role: 'seller', pin: '3214' },
                        { name: 'Vendeur 5', role: 'seller', pin: '3215' },
                      ]);
                    }}
                    className="btn-secondary flex-1 sm:flex-none whitespace-nowrap text-[11px] !min-h-[38px] !py-1.5 !px-3 bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                  >
                    <Sparkles size={12} className="shrink-0" />
                    <span>Preset (2 Mgr, 5 Sellers)</span>
                  </button>
                  <button
                    type="button"
                    onClick={addStaffRow}
                    className="btn-secondary flex-1 sm:flex-none whitespace-nowrap text-xs !min-h-[38px] !py-1.5 !px-3"
                  >
                    <Plus size={13} className="shrink-0" />
                    <span>Add Cashier</span>
                  </button>
                </div>
              </div>

              <div className="space-y-2.5 max-h-72 sm:max-h-80 overflow-y-auto overscroll-contain pr-0.5">
                {staffList.map((st, idx) => (
                  <div key={idx} className="inset-well !p-3 flex flex-col sm:flex-row sm:items-center gap-2">
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <input
                        type="text"
                        placeholder="Cashier Name"
                        value={st.name}
                        onChange={(e) => updateStaffRow(idx, 'name', e.target.value)}
                        className="input flex-1 min-w-0 !min-h-[40px] !px-3 text-xs"
                      />
                      {staffList.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeStaffRow(idx)}
                          aria-label="Remove staff member"
                          className="sm:hidden shrink-0 w-9 h-9 flex items-center justify-center text-stone-400 hover:text-rose-600 rounded-full transition-colors"
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-2 sm:shrink-0">
                      <select
                        value={st.role}
                        onChange={(e) => updateStaffRow(idx, 'role', e.target.value as any)}
                        className="input flex-1 sm:flex-none sm:w-28 !min-h-[40px] !px-3 text-xs"
                      >
                        <option value="seller">Cashier</option>
                        <option value="manager">Manager</option>
                      </select>
                      {/* Managers still sign in with a PIN; cashiers do not, so the
                          field only appears where it is actually used. */}
                      {st.role === 'manager' ? (
                        <input
                          type="text"
                          maxLength={6}
                          inputMode="numeric"
                          placeholder="PIN"
                          value={st.pin}
                          onChange={(e) => updateStaffRow(idx, 'pin', e.target.value)}
                          className="input w-24 sm:w-20 !min-h-[40px] !px-2.5 text-center font-mono text-xs tracking-wider shrink-0"
                        />
                      ) : (
                        <span className="w-24 sm:w-20 text-center text-[11px] font-semibold text-stone-400 shrink-0">
                          no PIN
                        </span>
                      )}
                      {staffList.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeStaffRow(idx)}
                          aria-label="Remove staff member"
                          className="hidden sm:flex shrink-0 w-8 h-8 items-center justify-center text-stone-400 hover:text-rose-600 rounded-full transition-colors"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-2.5 pt-2">
                <button type="button" onClick={() => setStep(2)} className="btn-secondary shrink-0">
                  <ArrowLeft size={14} /> Back
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleFinishSetup}
                  className="pill-action flex-1 min-w-0 !px-3 sm:!px-4"
                  data-testid="finish-setup"
                >
                  {loading ? <Loader2 size={15} className="animate-spin shrink-0" /> : <Users size={15} className="shrink-0" />}
                  <span className="truncate">Save Staff & Finish</span>
                </button>
              </div>
            </div>
          )}

          {/* STEP 4: READY */}
          {step === 4 && (
            <div className="py-6 flex flex-col items-center text-center space-y-5 animate-scale-in">
              <div className="w-16 h-16 rounded-3xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 flex items-center justify-center shadow-sm">
                <CheckCircle2 size={36} />
              </div>

              <div>
                <h2 className="page-title text-xl">Your Store is Ready!</h2>
                <p className="text-xs font-semibold text-stone-500 mt-1">{storeName}</p>
              </div>

              <div className="w-full inset-well p-4 text-left space-y-2 text-xs text-stone-600 dark:text-stone-300">
                <ReadyLine text="Store & receipt settings configured" />
                <ReadyLine text="Local database & products initialized" />
                <ReadyLine
                  text={adminPin.trim() ? 'Admin PIN protects settings, staff & backups' : 'Admin PIN not set — add one in Settings'}
                />
                <ReadyLine text="Cashiers can open the till by tapping their name" />
                <ReadyLine text="100% Offline-first operation enabled" />
              </div>

              <button
                type="button"
                onClick={() => navigate('/admin', { replace: true })}
                className="pill-action w-full !py-3.5 text-sm"
              >
                <span>Start Using Magida</span>
                <ArrowRight size={15} />
              </button>
            </div>
          )}
        </div>
      </div>
    </CanvasField>
  );
}

function ReadyLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2">
      <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
      <span>{text}</span>
    </div>
  );
}
