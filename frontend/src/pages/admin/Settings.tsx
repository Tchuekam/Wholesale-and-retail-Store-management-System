import React, { useEffect, useState } from 'react';
import { Store, KeyRound, Loader2, Save, Printer, Globe } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth, type StoreProfile } from '../../lib/auth';
import { useToast } from '../../components/ui/Toast';
import { setCurrency } from '../../lib/format';
import { ReceiptSheet } from '../../components/Receipt';
import { LanguageCard } from '../../components/LanguageCard';
import { ImageUploader } from '../../components/ImageUploader';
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
  const { store, user, refreshStore } = useAuth();
  const toast = useToast();
  const t = useT();

  return (
    <div className="space-y-4 max-w-3xl">
      <div>
        <h1 className="font-display font-extrabold text-xl sm:text-2xl">{t('settings.title')}</h1>
        <p className="text-xs text-ink/40 mt-0.5">{t('settings.subtitle')}</p>
      </div>

      <LanguageCard />
      <StoreForm store={store} onSaved={refreshStore} toast={toast} />
      <ReceiptPreview />
      <PasswordForm toast={toast} userName={user?.name ?? ''} />
    </div>
  );
}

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
    setSaving(true);
    try {
      await api.put('/auth/store', {
        name: form.name.trim(),
        address: form.address.trim() || null,
        phone: form.phone.trim() || null,
        email: form.email.trim() || null,
        currency: form.currency,
        receipt_footer: form.receipt_footer.trim() || null,
        momo_number: form.momo_number.trim() || null,
        om_number: form.om_number.trim() || null,
        logo_url: form.logo_url.trim() || null,
      });
      // Currency is formatted everywhere from this one value.
      setCurrency(form.currency);
      await onSaved();
      setDirty(false);
      toast.success(t('settings.storeSaved'));
    } catch (err: any) {
      toast.error(err.message || t('settings.storeSaved'));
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
          label="Logo de l'entreprise (Imprimé sur les reçus)"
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

function ReceiptPreview() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="card overflow-hidden">
      <button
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

function PasswordForm({ toast, userName }: { toast: ReturnType<typeof useToast>; userName: string }) {
  const t = useT();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (next.length < 6) {
      toast.error(t('settings.passwordTooShort'));
      return;
    }
    if (next !== confirm) {
      toast.error(t('settings.passwordMismatch'));
      return;
    }
    setSaving(true);
    try {
      await api.post('/auth/password', { current_password: current, new_password: next });
      setCurrent('');
      setNext('');
      setConfirm('');
      toast.success(t('settings.passwordChanged'));
    } catch (err: any) {
      toast.error(err.message || t('settings.passwordChanged'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="card overflow-hidden">
      <div className="flex items-center gap-2 px-4 sm:px-5 py-3.5 border-b border-black/5">
        <KeyRound size={16} className="text-ink/40" />
        <h2 className="font-display font-bold text-sm">{t('settings.yourPassword')}</h2>
        <span className="ml-auto text-[11px] text-ink/40 truncate max-w-[40%]">{userName}</span>
      </div>

      <div className="p-4 sm:p-5 space-y-3.5">
        <div>
          <label className="label">{t('settings.currentPassword')}</label>
          <input
            type="password"
            autoComplete="current-password"
            className="input"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label">{t('staff.newPassword')}</label>
            <input
              type="password"
              autoComplete="new-password"
              className="input"
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          </div>
          <div>
            <label className="label">{t('settings.repeatPassword')}</label>
            <input
              type="password"
              autoComplete="new-password"
              className="input"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
        </div>
        <p className="text-xs text-ink/40">
          {t('settings.passwordDeviceHint')}
        </p>
      </div>

      <div className="border-t border-black/5 p-4 flex justify-end">
        <button
          type="submit"
          disabled={saving || !current || !next}
          className="btn-primary w-full sm:w-auto sm:min-w-[160px]"
        >
          {saving && <Loader2 size={16} className="animate-spin" />}
          {saving ? t('settings.changing') : t('settings.changePassword')}
        </button>
      </div>
    </form>
  );
}
