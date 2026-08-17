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
    try {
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

      const res = await api.post<{ ok: boolean; token: string; user: any; store: any }>(
        '/setup/init',
        payload
      );

      if (res.ok && res.token) {
        setToken(res.token);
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
      <div className="w-full max-w-lg flex justify-end mb-2.5">
        <LanguageToggle />
      </div>

      <div className="w-full max-w-lg bg-surface-card dark:bg-ink-950 border border-ink-200/80 dark:border-ink-800 rounded-3xl p-6 sm:p-8 shadow-2xl animate-fade-in relative">
        {/* Header Branding */}
        <div className="flex items-center justify-between mb-6 pb-4 border-b border-ink-100 dark:border-ink-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-royal-500 to-royal-700 text-white flex items-center justify-center shadow-royal-glow">
              <Store size={20} strokeWidth={2.2} />
            </div>
            <div>
              <h1 className="text-lg font-bold text-ink-900 dark:text-ink-50">Magida Setup</h1>
              <p className="text-xs text-ink-400">First-time Store Configuration</p>
            </div>
          </div>
          <div className="text-xs font-semibold text-royal-600 dark:text-royal-400 bg-royal-50 dark:bg-royal-950/60 px-3 py-1.5 rounded-full">
            Step {step} of 4
          </div>
        </div>

        {error && (
          <div className="mb-5 p-3.5 rounded-xl bg-danger/10 text-danger text-xs font-medium animate-shake">
            {error}
          </div>
        )}

        {/* STEP 1: STORE PROFILE */}
        {step === 1 && (
          <div className="space-y-4 animate-scale-in">
            <div>
              <h2 className="text-xl font-bold text-ink-900 dark:text-ink-50">Name Your Store</h2>
              <p className="text-xs text-ink-500 mt-1">
                Enter your supermarket name and details as they should appear on receipts.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1.5">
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
                <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1.5">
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
                <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1.5">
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
              <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1.5">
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
              <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1.5">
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
              className="btn-primary w-full py-3.5 rounded-xl font-semibold flex items-center justify-center gap-2 mt-4"
            >
              Continue to Owner Account <ArrowRight size={16} />
            </button>
          </div>
        )}

        {/* STEP 2: OWNER ACCOUNT */}
        {step === 2 && (
          <div className="space-y-4 animate-scale-in">
            <div>
              <h2 className="text-xl font-bold text-ink-900 dark:text-ink-50">Create Owner Account</h2>
              <p className="text-xs text-ink-500 mt-1">
                This administrator account controls store settings, reports, and staff permissions.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1.5">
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
              <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1.5">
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
                <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1.5">
                  Password *
                </label>
                <input
                  type="password"
                  required
                  placeholder="Min. 6 chars"
                  value={ownerPassword}
                  onChange={(e) => setOwnerPassword(e.target.value)}
                  className="input"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-ink-700 dark:text-ink-300 mb-1.5">
                  Quick 4-Digit PIN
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

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="btn-secondary py-3.5 px-4 rounded-xl font-medium flex items-center gap-1.5"
              >
                <ArrowLeft size={16} /> Back
              </button>
              <button
                type="button"
                disabled={!ownerName.trim() || ownerPassword.length < 6}
                onClick={() => {
                  setError(null);
                  setStep(3);
                }}
                className="btn-primary flex-1 py-3.5 rounded-xl font-semibold flex items-center justify-center gap-2"
              >
                Continue to Staff <ArrowRight size={16} />
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: STAFF CASHIERS */}
        {step === 3 && (
          <div className="space-y-4 animate-scale-in">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-xl font-bold text-ink-900 dark:text-ink-50">Add Cashiers & Staff</h2>
                <p className="text-xs text-ink-500 mt-0.5">
                  Set quick 4-digit PINs so sellers can sign in with 1 tap.
                </p>
              </div>
              <button
                type="button"
                onClick={addStaffRow}
                className="btn-secondary text-xs px-3 py-1.5 rounded-xl flex items-center gap-1 shrink-0"
              >
                <Plus size={14} /> Add Cashier
              </button>
            </div>

            <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
              {staffList.map((st, idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-2 p-3 rounded-2xl bg-surface dark:bg-ink-900 border border-ink-200/80 dark:border-ink-800"
                >
                  <input
                    type="text"
                    placeholder="Cashier Name"
                    value={st.name}
                    onChange={(e) => updateStaffRow(idx, 'name', e.target.value)}
                    className="input flex-1 py-1.5 text-sm"
                  />
                  <select
                    value={st.role}
                    onChange={(e) => updateStaffRow(idx, 'role', e.target.value as any)}
                    className="input w-28 py-1.5 text-xs"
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
                    className="input w-20 py-1.5 text-center font-mono text-sm tracking-wider"
                  />
                  {staffList.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeStaffRow(idx)}
                      className="p-2 text-ink-400 hover:text-danger rounded-lg transition-colors"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="btn-secondary py-3.5 px-4 rounded-xl font-medium flex items-center gap-1.5"
              >
                <ArrowLeft size={16} /> Back
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={handleFinishSetup}
                className="btn-primary flex-1 py-3.5 rounded-xl font-semibold flex items-center justify-center gap-2"
              >
                {loading ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                Create & Launch Store
              </button>
            </div>
          </div>
        )}

        {/* STEP 4: READY */}
        {step === 4 && (
          <div className="py-6 flex flex-col items-center text-center space-y-5 animate-scale-in">
            <div className="w-20 h-20 rounded-3xl bg-success/15 text-success flex items-center justify-center shadow-lg">
              <CheckCircle2 size={48} />
            </div>

            <div>
              <h2 className="text-2xl font-extrabold text-ink-900 dark:text-ink-50">
                Your Store is Ready!
              </h2>
              <p className="text-sm font-medium text-royal-600 dark:text-royal-400 mt-1">
                {storeName}
              </p>
            </div>

            <div className="w-full bg-surface dark:bg-ink-900 border border-ink-200/80 dark:border-ink-800 rounded-2xl p-4 text-left space-y-2.5 text-xs text-ink-600 dark:text-ink-300">
              <div className="flex items-center gap-2">
                <CheckCircle2 size={15} className="text-success shrink-0" />
                <span>Store & receipt settings configured</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 size={15} className="text-success shrink-0" />
                <span>Local database & products initialized</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 size={15} className="text-success shrink-0" />
                <span>Local network discovery & pairing active</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 size={15} className="text-success shrink-0" />
                <span>100% Offline-first operation enabled</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => navigate('/admin', { replace: true })}
              className="btn-primary w-full py-4 rounded-2xl text-base font-bold flex items-center justify-center gap-2 shadow-royal-glow"
            >
              Start Using Magida <ArrowRight size={18} />
            </button>
          </div>
        )}
      </div>
    </CanvasField>
  );
}
