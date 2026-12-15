import React, { useState } from 'react';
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
} from 'lucide-react';
import { api, setToken, shouldFallBackOffline } from '../lib/api';
import { useAuth, type AuthUser, type StoreProfile } from '../lib/auth';
import { setupOfflineStoreAndUsers, rememberCredential } from '../lib/offlineAuth';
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
  const { refreshStore, checkSetupStatus, adoptSession } = useAuth();
  const t = useT();

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [storeCreated, setStoreCreated] = useState(false);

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

    try {
      const res = await api.post<{ ok: boolean; token: string; user: AuthUser; store: StoreProfile }>(
        '/setup/init',
        payload,
        { timeout: 5000 }
      );
      if (res.ok && res.token) {
        setToken(res.token);
        adoptSession(res.user, res.store);
        await checkSetupStatus();
        await refreshStore();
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
        const pinRes = await api
          .post<{ ok?: boolean; token?: string }>('/auth/pin', { pin: adminPin.trim() })
          .catch(() => null);
        if (pinRes?.token) setToken(pinRes.token);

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
      <div className="min-h-dvh flex flex-col items-center justify-center px-4 py-8 pt-safe pb-safe">
        {/* Top Floating Language Switcher */}
        <div className="w-full max-w-lg flex justify-end mb-3">
          <LanguageToggle />
        </div>

        <div className="w-full max-w-lg card p-6 sm:p-8 animate-fade-in relative">
          {/* Header Branding */}
          <div className="flex items-center justify-between mb-6 pb-4 border-b border-stone-200/60 dark:border-stone-800">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shadow-sm">
                <Store size={20} strokeWidth={2.2} />
              </div>
              <div>
                <h1 className="section-title text-base">Magida Setup</h1>
                <p className="meta-label">First-time Store Configuration</p>
              </div>
            </div>
            <div className="badge badge-neutral text-xs">Step {step} of 4</div>
          </div>

          {storeCreated && step < 4 && (
            <div className="mb-5 px-3.5 py-2 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/60 dark:border-emerald-800/40 flex items-center justify-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 size={14} />
              <span>
                {t('setup.storeCreated')} · {storeName}
              </span>
            </div>
          )}

          {error && (
            <div className="mb-5 p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200/60 dark:border-rose-800 text-rose-600 text-xs font-semibold animate-shake">
              {error}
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

              <div className="grid grid-cols-2 gap-3">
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

              <div className="grid grid-cols-2 gap-3">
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
                    className="input text-center font-mono tracking-[0.3em]"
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
                    className="input text-center font-mono tracking-[0.3em]"
                    data-testid="admin-pin-repeat"
                  />
                </div>
              </div>

              <div className="flex gap-2.5 pt-2">
                <button type="button" onClick={() => setStep(1)} className="btn-secondary">
                  <ArrowLeft size={14} /> Back
                </button>
                <button
                  type="button"
                  disabled={loading || !adminPin.trim()}
                  onClick={() => handleSavePin(false)}
                  className="pill-action flex-1"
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
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="section-title text-lg">Add Cashiers & Staff</h2>
                  <p className="meta-label mt-0.5">Cashiers open the till by tapping their name — no PIN needed.</p>
                </div>
                <div className="flex gap-1.5 shrink-0">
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
                    className="btn-secondary text-[11px] !py-1 !px-2.5 bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                  >
                    <Sparkles size={12} className="inline mr-1" /> Preset (2 Mgr, 5 Sellers)
                  </button>
                  <button type="button" onClick={addStaffRow} className="btn-secondary text-xs">
                    <Plus size={13} /> Add Cashier
                  </button>
                </div>
              </div>

              <div className="space-y-2.5 max-h-60 overflow-y-auto overscroll-contain pr-1">
                {staffList.map((st, idx) => (
                  <div key={idx} className="flex items-center gap-2 inset-well !p-2.5">
                    <input
                      type="text"
                      placeholder="Cashier Name"
                      value={st.name}
                      onChange={(e) => updateStaffRow(idx, 'name', e.target.value)}
                      className="input flex-1 !min-h-[38px] text-xs"
                    />
                    <select
                      value={st.role}
                      onChange={(e) => updateStaffRow(idx, 'role', e.target.value as any)}
                      className="input w-24 !min-h-[38px] text-xs"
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
                        className="input w-20 !min-h-[38px] text-center font-mono text-xs tracking-wider"
                      />
                    ) : (
                      <span className="w-20 text-center text-[10px] font-semibold text-stone-400 shrink-0">
                        no PIN
                      </span>
                    )}
                    {staffList.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeStaffRow(idx)}
                        className="p-1.5 text-stone-400 hover:text-rose-600 rounded-full transition-colors"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex gap-2.5 pt-2">
                <button type="button" onClick={() => setStep(2)} className="btn-secondary">
                  <ArrowLeft size={14} /> Back
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleFinishSetup}
                  className="pill-action flex-1"
                  data-testid="finish-setup"
                >
                  {loading ? <Loader2 size={15} className="animate-spin" /> : <Users size={15} />}
                  <span>Save Staff & Finish</span>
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
