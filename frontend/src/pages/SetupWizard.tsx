import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Store,
  User,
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
import { api, setToken } from '../lib/api';
import { useAuth } from '../lib/auth';
import { setupOfflineStoreAndUsers } from '../lib/offlineAuth';
import { CanvasField } from '../components/ui/Surface';
import { LanguageToggle } from '../components/LanguageCard';

interface StaffDraft {
  name: string;
  role: 'seller' | 'manager';
  pin: string;
}

export default function SetupWizard() {
  const navigate = useNavigate();
  const { refreshStore, checkSetupStatus } = useAuth();

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1: Store
  const [storeName, setStoreName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [currency, setCurrency] = useState('XAF');
  const [receiptFooter, setReceiptFooter] = useState('Merci pour votre visite !');

  // Step 2: Owner
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [ownerPin, setOwnerPin] = useState('');

  // Step 3: Staff
  const [staffList, setStaffList] = useState<StaffDraft[]>([
    { name: 'Caisse 1', role: 'seller', pin: '1234' },
  ]);

  const addStaffRow = () => {
    setStaffList((prev) => [
      ...prev,
      { name: `Caisse ${prev.length + 1}`, role: 'seller', pin: '1234' },
    ]);
  };

  const removeStaffRow = (index: number) => {
    setStaffList((prev) => prev.filter((_, i) => i !== index));
  };

  const updateStaffRow = (index: number, field: keyof StaffDraft, value: string) => {
    setStaffList((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [field]: value } : item))
    );
  };

  const handleFinishSetup = async () => {
    setLoading(true);
    setError(null);

    const payload = {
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
        password: ownerPassword.trim(),
        pin: ownerPin.trim() || undefined,
      },
      staff: staffList.filter((s) => s.name.trim().length > 0),
    };

    try {
      // 1. Try remote API first with a short timeout
      try {
        const res = await api.post<{ ok: boolean; token: string; user: any; store: any }>(
          '/setup/init',
          payload,
          { timeout: 5000 }
        );

        if (res.ok && res.token) {
          setToken(res.token);
          await checkSetupStatus();
          await refreshStore();
          setStep(4);
          return;
        }
      } catch (networkErr) {
        console.warn('Remote setup initialization skipped, falling back to standalone offline setup:', networkErr);
      }

      // 2. Fallback to full offline store initialization
      const offlineRes = await setupOfflineStoreAndUsers(payload);
      if (offlineRes.ok && offlineRes.token) {
        setToken(offlineRes.token);
        await checkSetupStatus();
        await refreshStore();
        setStep(4);
      } else {
        setError('Setup failed. Please try again.');
      }
    } catch (err: any) {
      setError(err.message || 'Setup initialization error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <CanvasField className="flex flex-col items-center justify-center min-h-screen px-4 py-8">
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
          <div className="badge badge-neutral text-xs">
            Step {step} of 4
          </div>
        </div>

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
              <label className="label">
                Store Name *
              </label>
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
                <label className="label">
                  Phone Number
                </label>
                <input
                  type="tel"
                  placeholder="e.g. +237 690 00 00 00"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="input"
                />
              </div>
              <div>
                <label className="label">
                  Currency
                </label>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="input"
                >
                  <option value="XAF">FCFA (XAF)</option>
                  <option value="EUR">Euro (€)</option>
                  <option value="USD">Dollar ($)</option>
                  <option value="GNF">GNF</option>
                  <option value="CDF">CDF</option>
                </select>
              </div>
            </div>

            <div>
              <label className="label">
                Address / Location
              </label>
              <input
                type="text"
                placeholder="e.g. Akwa, Douala"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="input"
              />
            </div>

            <div>
              <label className="label">
                Receipt Tagline
              </label>
              <input
                type="text"
                placeholder="e.g. Merci pour votre visite !"
                value={receiptFooter}
                onChange={(e) => setReceiptFooter(e.target.value)}
                className="input"
              />
            </div>

            <button
              type="button"
              disabled={!storeName.trim()}
              onClick={() => {
                setError(null);
                setStep(2);
              }}
              className="pill-action w-full mt-4"
            >
              <span>Continue to Owner Account</span>
              <ArrowRight size={14} />
            </button>

            <button
              type="button"
              onClick={() => navigate('/admin')}
              className="w-full text-xs text-stone-500 hover:text-stone-800 font-semibold py-1.5 text-center mt-2"
            >
              Passer la configuration et entrer directement (Mode Invité)
            </button>
          </div>
        )}

        {/* STEP 2: OWNER ACCOUNT */}
        {step === 2 && (
          <div className="space-y-4 animate-scale-in">
            <div>
              <h2 className="section-title text-lg">Create Owner Account</h2>
              <p className="meta-label mt-0.5">
                This administrator account controls store settings, reports, and staff permissions.
              </p>
            </div>

            <div>
              <label className="label">
                Owner / Manager Name *
              </label>
              <input
                type="text"
                required
                autoFocus
                placeholder="e.g. Rostand"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                className="input"
              />
            </div>

            <div>
              <label className="label">
                Email or Username
              </label>
              <input
                type="text"
                placeholder="e.g. admin@store.local or owner@gmail.com"
                value={ownerEmail}
                onChange={(e) => setOwnerEmail(e.target.value)}
                className="input"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">
                  Password (Optional)
                </label>
                <input
                  type="password"
                  placeholder="Optional (min. 6 chars)"
                  value={ownerPassword}
                  onChange={(e) => setOwnerPassword(e.target.value)}
                  className="input"
                />
              </div>
              <div>
                <label className="label">
                  Quick 4-Digit PIN (Optional)
                </label>
                <input
                  type="password"
                  maxLength={6}
                  inputMode="numeric"
                  placeholder="e.g. 1234"
                  value={ownerPin}
                  onChange={(e) => setOwnerPin(e.target.value)}
                  className="input"
                />
              </div>
            </div>

            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="btn-secondary"
              >
                <ArrowLeft size={14} /> Back
              </button>
              <button
                type="button"
                disabled={!ownerName.trim() || (ownerPassword.length > 0 && ownerPassword.length < 6)}
                onClick={() => {
                  setError(null);
                  setStep(3);
                }}
                className="pill-action flex-1"
              >
                <span>Continue to Staff</span>
                <ArrowRight size={14} />
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: STAFF CASHIERS */}
        {step === 3 && (
          <div className="space-y-4 animate-scale-in">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="section-title text-lg">Add Cashiers & Staff</h2>
                <p className="meta-label mt-0.5">
                  Set quick 4-digit PINs so sellers can sign in with 1 tap.
                </p>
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
                <button
                  type="button"
                  onClick={addStaffRow}
                  className="btn-secondary text-xs"
                >
                  <Plus size={13} /> Add Cashier
                </button>
              </div>
            </div>

            <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
              {staffList.map((st, idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-2 inset-well !p-2.5"
                >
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
                  <input
                    type="text"
                    maxLength={6}
                    inputMode="numeric"
                    placeholder="PIN"
                    value={st.pin}
                    onChange={(e) => updateStaffRow(idx, 'pin', e.target.value)}
                    className="input w-18 !min-h-[38px] text-center font-mono text-xs tracking-wider"
                  />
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
              <button
                type="button"
                onClick={() => setStep(2)}
                className="btn-secondary"
              >
                <ArrowLeft size={14} /> Back
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={handleFinishSetup}
                className="pill-action flex-1"
              >
                {loading ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
                <span>Create & Launch Store</span>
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
              <h2 className="page-title text-xl">
                Your Store is Ready!
              </h2>
              <p className="text-xs font-semibold text-stone-500 mt-1">
                {storeName}
              </p>
            </div>

            <div className="w-full inset-well p-4 text-left space-y-2 text-xs text-stone-600 dark:text-stone-300">
              <div className="flex items-center gap-2">
                <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
                <span>Store & receipt settings configured</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
                <span>Local database & products initialized</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
                <span>Local network discovery & pairing active</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
                <span>100% Offline-first operation enabled</span>
              </div>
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
    </CanvasField>
  );
}
