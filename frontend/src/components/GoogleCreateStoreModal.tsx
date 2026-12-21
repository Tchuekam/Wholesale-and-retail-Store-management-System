import React, { useState } from 'react';
import { Store, X, Loader2, AlertCircle, ShieldCheck } from 'lucide-react';
import { useT } from '../lib/i18n';
import { pinRejectionKey, validatePin, type PinRejection } from '../lib/adminPin';
import type { GoogleProfile } from '../lib/auth';

interface StoreSetupModalProps {
  open: boolean;
  mode: 'google_signup' | 'new_store';
  profile?: GoogleProfile | null;
  onClose: () => void;
  onSubmit: (data: {
    store_name: string;
    currency: string;
    phone?: string;
    address?: string;
    pin?: string;
  }) => Promise<void>;
}

const CURRENCIES = [
  { code: 'XAF', label: 'FCFA (XAF)' },
  { code: 'EUR', label: 'Euro (€)' },
  { code: 'USD', label: 'Dollar ($)' },
  { code: 'XOF', label: 'FCFA (XOF)' },
  { code: 'GNF', label: 'GNF' },
  { code: 'CDF', label: 'CDF' },
  { code: 'NGN', label: 'NGN' },
  { code: 'GHS', label: 'GHS' },
];

export function GoogleCreateStoreModal({
  open,
  mode,
  profile,
  onClose,
  onSubmit,
}: StoreSetupModalProps) {
  const t = useT();
  const [storeName, setStoreName] = useState('');
  const [currency, setCurrency] = useState('XAF');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmedName = storeName.trim();
    if (trimmedName.length < 2) {
      setError(t('google.storeNameRequired'));
      return;
    }

    const trimmedPin = pin.trim();
    if (mode === 'google_signup' && trimmedPin) {
      const check = validatePin(trimmedPin);
      if (!check.ok) {
        setError(t(pinRejectionKey(check.reason as PinRejection)));
        return;
      }
    }

    setSaving(true);
    try {
      await onSubmit({
        store_name: trimmedName,
        currency,
        phone: phone.trim() || undefined,
        address: address.trim() || undefined,
        pin: mode === 'google_signup' && trimmedPin ? trimmedPin : undefined,
      });
      setStoreName('');
      setPhone('');
      setAddress('');
      setPin('');
    } catch (err: any) {
      if (typeof err?.message === 'string' && err.message.startsWith('PENDING_SYNC:')) {
        const count = err.message.split(':')[1] || '1';
        setError(t('stores.pendingSyncBlocked', { count }));
      } else {
        setError(err?.message || (mode === 'google_signup' ? t('google.authFailed') : t('stores.createFailed')));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'google_signup' ? t('google.createStoreTitle') : t('stores.newStoreTitle')}
    >
      <div className="w-full max-w-md card p-5 sm:p-6 animate-pop-in relative max-h-[90vh] overflow-y-auto">
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          aria-label={t('common.close')}
          className="absolute right-4 top-4 w-8 h-8 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 flex items-center justify-center transition"
        >
          <X size={16} />
        </button>

        <div className="flex items-start gap-3 pr-8 mb-4">
          <div className="w-11 h-11 rounded-2xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0">
            <Store size={20} strokeWidth={2.2} />
          </div>
          <div className="min-w-0">
            <h2 className="section-title text-base">
              {mode === 'google_signup' ? t('google.createStoreTitle') : t('stores.newStoreTitle')}
            </h2>
            <p className="meta-label mt-0.5 leading-relaxed">
              {mode === 'google_signup' ? t('google.createStoreSubtitle') : t('stores.newStoreSubtitle')}
            </p>
          </div>
        </div>

        {mode === 'google_signup' && profile && (
          <div className="mb-4 px-3 py-2 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800/50 flex items-center gap-2.5 text-xs text-emerald-900 dark:text-emerald-200">
            {profile.picture ? (
              <img
                src={profile.picture}
                alt={profile.name}
                className="w-7 h-7 rounded-full object-cover shrink-0"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="w-7 h-7 rounded-full bg-emerald-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                {profile.name.slice(0, 2).toUpperCase()}
              </div>
            )}
            <span className="truncate font-medium">
              {t('google.signedInAs', { email: profile.email })}
            </span>
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200/60 dark:border-rose-800 text-rose-600 text-xs font-semibold flex items-center gap-2">
            <AlertCircle size={15} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label className="label">{t('google.storeNameLabel')}</label>
            <input
              type="text"
              required
              autoFocus
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              placeholder={t('google.storeNamePlaceholder')}
              className="input"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label">{t('google.currencyLabel')}</label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="input"
              >
                {CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">{t('google.phoneLabel')}</label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+237 6..."
                className="input"
              />
            </div>
          </div>

          <div>
            <label className="label">{t('google.addressLabel')}</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={t('setup.addressPlaceholder')}
              className="input"
            />
          </div>

          {mode === 'google_signup' && (
            <div className="inset-well p-3 space-y-1.5">
              <label className="label flex items-center gap-1.5">
                <ShieldCheck size={13} className="text-stone-500" />
                <span>{t('google.pinOptionalLabel')}</span>
              </label>
              <input
                type="password"
                maxLength={8}
                inputMode="numeric"
                autoComplete="new-password"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder={t('setup.pinPlaceholder')}
                className="input font-mono tracking-widest text-center placeholder:font-sans placeholder:tracking-normal"
              />
              <p className="text-[11px] text-stone-500">{t('google.pinOptionalHint')}</p>
            </div>
          )}

          <div className="pt-2 flex gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="btn-secondary shrink-0"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={saving || storeName.trim().length < 2}
              className="pill-action flex-1 min-w-0"
            >
              {saving && <Loader2 size={14} className="animate-spin shrink-0" />}
              <span className="truncate">
                {saving
                  ? t('google.creatingStore')
                  : mode === 'google_signup'
                    ? t('google.createAndOpen')
                    : t('stores.createButton')}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
