import React, { useCallback, useEffect, useState } from 'react';
import { Plus, X, Power, KeyRound, Loader2, Users, Percent, ShieldCheck, Copy, Check, Activity, ChevronRight, WifiOff } from 'lucide-react';
import { api, shouldFallBackOffline } from '../../lib/api';
import { db } from '../../db/dexie';
import { getCachedStaffList } from '../../lib/offlineAuth';
import { getOfflineSalesList, getOfflineSaleDetail } from '../../lib/offlineData';
import { formatMoney, formatDate, formatDateTime, paymentLabel } from '../../lib/format';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import { SkeletonCards } from '../../components/ui/Skeleton';
import { ReceiptModal } from '../../components/Receipt';
import type { ReceiptData } from '../../lib/receipt';
import { useT, type Translate } from '../../lib/i18n';
import { pinRejectionKey, validatePin } from '../../lib/adminPin';
import { visibleEmail } from '../../lib/people';
import { useLiveRefresh } from '../../lib/liveSync';

interface Staff {
  id: number;
  name: string;
  email: string;
  role: 'manager' | 'seller';
  active: boolean;
  created_at: string;
  max_discount_percent: string;
  last_login_at: string | null;
  sales_count_30d: string;
  revenue_30d: string;
  last_sale_at: string | null;
}

interface SellerSaleItem {
  id: number;
  receipt_number: string | null;
  subtotal: string;
  discount: string;
  total: string;
  payment_method: string;
  amount_paid: string;
  status: string;
  created_at: string;
  customer_name?: string | null;
  customer_phone?: string | null;
  item_count: string;
}

export default function Sellers() {
  const confirm = useConfirm();
  const toast = useToast();
  const t = useT();
  const [staff, setStaff] = useState<Staff[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Staff | null>(null);
  const [resetting, setResetting] = useState<Staff | null>(null);
  const [selectedSellerId, setSelectedSellerId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const selectedSeller = staff.find((s) => s.id === selectedSellerId) || null;

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const data = await api.get<Staff[]>('/auth/sellers', { timeout: 4000 });
      setStaff(Array.isArray(data) ? data : []);
      setOffline(false);
    } catch (err: any) {
      if (shouldFallBackOffline(err)) {
        try {
          const cached = getCachedStaffList().filter((u) => u.role === 'seller' || u.role === 'manager');
          const cutoff30 = Date.now() - 30 * 86400000;
          const allSales = await db.salesQueue.toArray();
          const statsBySeller = new Map<number, { count: number; rev: number; lastAt: string | null }>();
          for (const s of allSales) {
            const ts = new Date(s.created_at).getTime();
            const cur = statsBySeller.get(s.seller_id) || { count: 0, rev: 0, lastAt: null };
            if (ts >= cutoff30) {
              cur.count += 1;
              cur.rev += Number(s.total) || 0;
            }
            if (!cur.lastAt || s.created_at > cur.lastAt) cur.lastAt = s.created_at;
            statsBySeller.set(s.seller_id, cur);
          }
          setStaff(
            cached.map((u) => {
              const st = statsBySeller.get(u.id);
              return {
                id: u.id,
                name: u.name,
                email: u.email,
                role: u.role === 'manager' ? 'manager' : 'seller',
                active: true,
                created_at: new Date().toISOString(),
                max_discount_percent: String(u.max_discount_percent ?? 0),
                last_login_at: null,
                sales_count_30d: String(st?.count ?? 0),
                revenue_30d: String(st?.rev ?? 0),
                last_sale_at: st?.lastAt ?? null,
              };
            })
          );
          setOffline(true);
          return;
        } catch {}
      }
      if (!quiet) setError(err?.message || t('staff.loadFailed'));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    load();
    // Keeps the 30-day figures current while the page is open.
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        load(true);
      }
    }, 20000);
    return () => clearInterval(timer);
  }, [load]);

  useLiveRefresh(['staff', 'sales', 'devices'], () => load(true));

  async function toggleActive(s: Staff) {
    if (s.active) {
      const ok = await confirm({
        title: t('staff.disableTitle', { name: s.name }),
        message: t('staff.disableBody'),
        confirmLabel: t('staff.disable'),
        destructive: true,
      });
      if (!ok) return;
    }
    setBusyId(s.id);
    try {
      await api.patch(`/auth/sellers/${s.id}`, { active: !s.active });
      toast.success(s.active ? t('staff.disabled', { name: s.name }) : t('staff.enabled', { name: s.name }));
      await load(true);
    } catch (err: any) {
      toast.error(err?.message || t('staff.updateFailed'));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-3 max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display font-extrabold text-xl sm:text-2xl">{t('staff.title')}</h1>
          <p className="text-xs text-ink/40 mt-0.5">
            {t('staff.summary', { count: staff.filter((s) => s.active).length })}
          </p>
        </div>
        <button onClick={() => setAdding(true)} className="btn-primary shrink-0">
          <Plus size={16} /> {t('staff.add')}
        </button>
      </div>

      {offline && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200/70 flex items-center gap-2 text-xs text-amber-900 font-medium">
          <WifiOff size={14} className="shrink-0 text-amber-600" />
          <span className="flex-1">{t('dash.offlineNotice')}</span>
          <button onClick={() => load()} className="shrink-0 font-bold underline">
            {t('common.retry')}
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5 flex items-center justify-between gap-3">
          {error}
          <button onClick={() => setError(null)} aria-label={t('common.dismiss')}>
            <X size={16} />
          </button>
        </div>
      )}

      {loading ? (
        <SkeletonCards rows={3} />
      ) : staff.length === 0 ? (
        <div className="card p-10 text-center flex flex-col items-center gap-2">
          <Users size={28} className="text-ink/20" />
          <div className="font-semibold text-sm">{t('staff.emptyTitle')}</div>
          <p className="text-sm text-ink/40 max-w-xs">
            {t('staff.emptyBody')}
          </p>
          <button onClick={() => setAdding(true)} className="btn-primary mt-2">
            <Plus size={16} /> {t('staff.add')}
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          {staff.map((s) => (
            <div key={s.id} className={`card p-3.5 ${s.active ? '' : 'opacity-60'}`}>
              <div className="flex items-start justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setSelectedSellerId(s.id)}
                  className="min-w-0 flex-1 text-left group"
                  aria-label={t('staff.openActivity', { name: s.name })}
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-sm group-hover:underline flex items-center gap-1.5">
                      {s.name}
                      <ChevronRight size={14} className="text-ink/30 opacity-0 group-hover:opacity-100 transition" />
                    </span>
                    <RoleBadge role={s.role} t={t} />
                    {!s.active && <span className="badge badge-danger">{t('staff.inactive')}</span>}
                  </div>
                  {visibleEmail(s.email) && <div className="text-xs text-ink/50 truncate mt-0.5">{visibleEmail(s.email)}</div>}
                </button>
                <button
                  onClick={() => toggleActive(s)}
                  disabled={busyId === s.id}
                  className={`btn-icon shrink-0 ${s.active ? 'text-ink/50' : 'text-success'}`}
                  title={s.active ? t('staff.disableAccount') : t('staff.enableAccount')}
                  aria-label={s.active ? t('staff.disableNamed', { name: s.name }) : t('staff.enableNamed', { name: s.name })}
                >
                  {busyId === s.id ? <Loader2 size={16} className="animate-spin" /> : <Power size={16} />}
                </button>
              </div>

              <button
                type="button"
                onClick={() => setSelectedSellerId(s.id)}
                aria-label={t('staff.openActivity', { name: s.name })}
                className="w-full grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-black/5 text-center hover:bg-black/[0.015] rounded-lg transition"
              >
                <Metric label={t('staff.salesMetric')} value={s.sales_count_30d || '0'} />
                <Metric label={t('staff.revenueMetric')} value={formatMoney(s.revenue_30d || 0, { compact: true })} />
                <Metric
                  label={t('staff.lastActive')}
                  value={lastActiveLabel(s)}
                />
              </button>

              <div className="flex items-center gap-2 mt-3 pt-3 border-t border-black/5 flex-wrap">
                <span className="text-xs text-ink/40 flex items-center gap-1 mr-auto">
                  <Percent size={12} />
                  {Number(s.max_discount_percent) > 0
                    ? t('staff.mayDiscount', { percent: Number(s.max_discount_percent) })
                    : t('staff.noDiscounts')}
                </span>
                <button
                  onClick={() => setSelectedSellerId(s.id)}
                  className="btn-secondary !py-1.5 !px-2.5 text-xs font-semibold flex items-center gap-1"
                >
                  <Activity size={14} /> {t('staff.viewActivity')}
                </button>
                <button onClick={() => setEditing(s)} className="btn-ghost !py-1.5 !px-2.5 text-xs">
                  <ShieldCheck size={14} /> {t('staff.permissions')}
                </button>
                <button
                  onClick={() => setResetting(s)}
                  className="btn-ghost !py-1.5 !px-2.5 text-xs"
                  title={t('staff.resetPassword')}
                  aria-label={t('staff.resetNamed', { name: s.name })}
                >
                  <KeyRound size={14} /> <span className="hidden xs:inline">{t('staff.reset')}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {adding && (
        <AddStaffModal
          onClose={() => setAdding(false)}
          onAdded={(name) => {
            setAdding(false);
            toast.success(t('staff.created', { name }));
            load(true);
          }}
        />
      )}

      {editing && (
        <PermissionsModal
          staff={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            toast.success(t('staff.permissionsSaved', { name: editing.name }));
            setEditing(null);
            load(true);
          }}
        />
      )}

      {resetting && <ResetPasswordModal staff={resetting} onClose={() => setResetting(null)} />}

      {selectedSeller && (
        <SellerActivityModal
          seller={selectedSeller}
          onClose={() => setSelectedSellerId(null)}
          onEditPermissions={(s) => setEditing(s)}
          onResetPassword={(s) => setResetting(s)}
          onToggleActive={(s) => toggleActive(s)}
          busyId={busyId}
          covered={Boolean(editing || resetting)}
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function lastActiveLabel(s: Staff): string {
  if (s.last_sale_at) return formatDate(s.last_sale_at);
  if (s.last_login_at) return formatDate(s.last_login_at);
  return '—';
}

function RoleBadge({ role, t }: { role: Staff['role']; t: Translate }) {
  return (
    <span className={role === 'manager' ? 'badge badge-info' : 'badge badge-neutral'}>
      {role === 'manager' ? t('staff.roleManager') : t('staff.roleSeller')}
    </span>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-ink/40 truncate">{label}</div>
      <div className="font-semibold text-sm tabular-nums break-words">{value}</div>
    </div>
  );
}

/** Suggests a password the admin can hand over, rather than inventing a weak one. */
function suggestPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

function PasswordField({
  id,
  value,
  onChange,
  label,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  label?: string;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard blocked — the value is visible on screen anyway */
    }
  }

  return (
    <div>
      <label className="label" htmlFor={id}>{label ?? t('staff.tempPassword')}</label>
      <div className="flex gap-2">
        <input
          id={id}
          type="text"
          className="input font-mono"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
        <button
          type="button"
          onClick={copy}
          disabled={!value}
          className="btn-ghost shrink-0 !px-3"
          title={copied ? t('staff.copied') : t('staff.copy')}
          aria-label={copied ? t('staff.copied') : t('staff.copy')}
        >
          {copied ? <Check size={16} className="text-success" /> : <Copy size={16} />}
        </button>
      </div>
      <button type="button" onClick={() => onChange(suggestPassword())} className="text-xs font-semibold text-ink-900 underline py-1.5 -mb-1.5">
        {t('staff.suggestPassword')}
      </button>
    </div>
  );
}

/** Checks shared by the add and edit forms: the server applies the same rules. */
function staffFormProblem(t: Translate, pin: string, discount: string): string | null {
  if (pin.trim()) {
    const check = validatePin(pin.trim());
    if (!check.ok) return t(pinRejectionKey(check.reason));
  }
  const limit = Number(discount || 0);
  if (!Number.isFinite(limit) || limit < 0 || limit > 100) return t('staff.discountInvalid');
  return null;
}

function AddStaffModal({ onClose, onAdded }: { onClose: () => void; onAdded: (name: string) => void }) {
  const t = useT();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(suggestPassword);
  // Never pre-filled: a PIN everyone starts with is a PIN anyone can guess.
  const [pin, setPin] = useState('');
  const [role, setRole] = useState<'seller' | 'manager'>('seller');
  const [discount, setDiscount] = useState('0');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!name.trim()) return setError(t('staff.nameRequired'));
    if (!email.trim()) return setError(t('staff.emailRequired'));
    if (password.trim().length < 6) return setError(t('staff.passwordTooShort'));
    const problem = staffFormProblem(t, pin, discount);
    if (problem) return setError(problem);
    setSaving(true);
    setError(null);
    try {
      await api.post('/auth/sellers', {
        name: name.trim(),
        email: email.trim(),
        password,
        pin: pin.trim() || undefined,
        role,
        max_discount_percent: Number(discount) || 0,
      });
      onAdded(name.trim());
    } catch (err: any) {
      setError(err?.message || t('staff.createFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="sheet-backdrop !z-50"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="sheet sm:!max-w-sm"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-staff-title"
        noValidate
      >
        <div className="sticky top-0 bg-white flex items-center justify-between px-5 py-4 border-b border-black/5 z-10">
          <h2 id="add-staff-title" className="font-display font-bold text-lg">{t('staff.add')}</h2>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label={t('common.close')}>
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {error && <div role="alert" className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5">{error}</div>}

          <div>
            <label className="label" htmlFor="staff-name">{t('staff.fullName')}</label>
            <input id="staff-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={120} />
          </div>
          <div>
            <label className="label" htmlFor="staff-email">{t('staff.email')}</label>
            <input
              id="staff-email"
              type="email"
              inputMode="email"
              autoComplete="off"
              className="input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <fieldset>
            <legend className="label">{t('staff.role')}</legend>
            <RoleChoice role={role} onChange={setRole} t={t} />
          </fieldset>

          <div className="grid grid-cols-1 xs:grid-cols-2 gap-2">
            <div>
              <label className="label" htmlFor="staff-pin">{t('staff.pinOptional')}</label>
              <input
                id="staff-pin"
                type="text"
                maxLength={8}
                inputMode="numeric"
                autoComplete="off"
                className="input font-mono text-center tracking-widest"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                placeholder={t('staff.pinPlaceholder')}
              />
            </div>
            <div>
              <label className="label" htmlFor="staff-discount">{t('staff.discountLimit')}</label>
              <input
                id="staff-discount"
                type="number"
                inputMode="decimal"
                min="0"
                max="100"
                className="input"
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
              />
            </div>
          </div>

          <PasswordField id="staff-password" value={password} onChange={setPassword} />
          <p className="text-xs text-ink/50 -mt-1">{t('staff.shareHint')}</p>
        </div>

        <div className="sticky bottom-0 bg-white border-t border-black/5 p-4 pb-safe">
          <button type="submit" disabled={saving} className="btn-primary w-full !py-3.5">
            {saving && <Loader2 size={16} className="animate-spin" />}
            {saving ? t('staff.creating') : t('staff.createAccount')}
          </button>
        </div>
      </form>
    </div>
  );
}

function RoleChoice({
  role,
  onChange,
  t,
}: {
  role: 'seller' | 'manager';
  onChange: (role: 'seller' | 'manager') => void;
  t: Translate;
}) {
  return (
    <div className="grid grid-cols-2 gap-1.5" role="radiogroup">
      <RoleButton
        active={role === 'seller'}
        onClick={() => onChange('seller')}
        title={t('staff.roleSeller')}
        hint={t('staff.roleSellerHint')}
      />
      <RoleButton
        active={role === 'manager'}
        onClick={() => onChange('manager')}
        title={t('staff.roleManager')}
        hint={t('staff.roleManagerHint')}
      />
    </div>
  );
}

function RoleButton({
  active,
  onClick,
  title,
  hint,
}: {
  active: boolean;
  onClick: () => void;
  title: string;
  hint: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={`rounded-xl py-2.5 px-3 text-left transition active:scale-95 border ${
        active ? 'bg-stone-900 border-stone-900 text-white' : 'bg-white border-stone-200 text-ink/70 hover:border-stone-300'
      }`}
    >
      <div className="text-sm font-semibold">{title}</div>
      <div className={`text-[11px] ${active ? 'text-white/70' : 'text-ink/50'}`}>{hint}</div>
    </button>
  );
}

function PermissionsModal({
  staff,
  onClose,
  onSaved,
}: {
  staff: Staff;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const [role, setRole] = useState<'seller' | 'manager'>(staff.role);
  const [discount, setDiscount] = useState(String(Number(staff.max_discount_percent) || 0));
  const [pin, setPin] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const problem = staffFormProblem(t, pin, discount);
    if (problem) return setError(problem);
    setSaving(true);
    setError(null);
    try {
      await api.patch(`/auth/sellers/${staff.id}`, {
        role,
        max_discount_percent: Number(discount) || 0,
        pin: pin.trim() ? pin.trim() : undefined,
      });
      onSaved();
    } catch (err: any) {
      setError(err?.message || t('staff.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="sheet-backdrop !z-50"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="sheet sm:!max-w-sm"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="permissions-title"
        noValidate
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-black/5">
          <h2 id="permissions-title" className="font-display font-bold text-lg truncate pr-2">{staff.name}</h2>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label={t('common.close')}>
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {error && <div role="alert" className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5">{error}</div>}

          <fieldset>
            <legend className="label">{t('staff.role')}</legend>
            <RoleChoice role={role} onChange={setRole} t={t} />
          </fieldset>

          <div className="grid grid-cols-1 xs:grid-cols-2 gap-2">
            <div>
              <label className="label" htmlFor="perm-pin">{t('staff.newPin')}</label>
              <input
                id="perm-pin"
                type="text"
                maxLength={8}
                inputMode="numeric"
                autoComplete="off"
                className="input font-mono text-center tracking-widest"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                placeholder={t('staff.newPinPlaceholder')}
              />
            </div>
            <div>
              <label className="label" htmlFor="perm-discount">{t('staff.discountLimit')}</label>
              <input
                id="perm-discount"
                type="number"
                inputMode="decimal"
                min="0"
                max="100"
                className="input"
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
              />
            </div>
          </div>
          <p className="text-xs text-ink/50">{t('staff.discountApplyHint')}</p>
        </div>

        <div className="border-t border-black/5 p-4 pb-safe">
          <button type="submit" disabled={saving} className="btn-primary w-full !py-3.5">
            {saving && <Loader2 size={16} className="animate-spin" />}
            {saving ? t('common.saving') : t('staff.savePermissions')}
          </button>
        </div>
      </form>
    </div>
  );
}

function ResetPasswordModal({ staff, onClose }: { staff: Staff; onClose: () => void }) {
  const t = useT();
  const [password, setPassword] = useState(suggestPassword);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (password.trim().length < 6) {
      setError(t('staff.passwordTooShort'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.post(`/auth/sellers/${staff.id}/password`, { password });
      setDone(true);
    } catch (err: any) {
      setError(err?.message || t('staff.resetFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="sheet-backdrop !z-50"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="sheet sm:!max-w-sm"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="reset-title"
        noValidate
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-black/5">
          <h2 id="reset-title" className="font-display font-bold text-lg truncate pr-2">{t('staff.resetPassword')}</h2>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label={t('common.close')}>
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {error && <div role="alert" className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5">{error}</div>}

          {done ? (
            <div className="text-center py-4" role="status">
              <div className="w-11 h-11 rounded-full bg-success-soft text-success flex items-center justify-center mx-auto mb-3">
                <Check size={20} />
              </div>
              <div className="font-semibold text-sm mb-1">{t('staff.resetDone')}</div>
              <p className="text-sm text-ink/60 mb-3">{t('staff.resetGive', { name: staff.name })}</p>
              <div className="font-mono text-base font-bold bg-black/5 rounded-xl py-3 px-4 select-all break-all">
                {password}
              </div>
              <p className="text-xs text-ink/50 mt-3">{t('staff.resetHint')}</p>
            </div>
          ) : (
            <>
              <p className="text-sm text-ink/60">{t('staff.resetIntro', { name: staff.name })}</p>
              <PasswordField id="reset-password" value={password} onChange={setPassword} label={t('staff.newPassword')} />
            </>
          )}
        </div>

        <div className="border-t border-black/5 p-4 pb-safe">
          {done ? (
            <button type="button" onClick={onClose} className="btn-primary w-full !py-3.5">
              {t('common.done')}
            </button>
          ) : (
            <button type="submit" disabled={saving} className="btn-danger w-full !py-3.5">
              {saving && <Loader2 size={16} className="animate-spin" />}
              {saving ? t('staff.resetting') : t('staff.resetPassword')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

function SellerActivityModal({
  seller,
  onClose,
  onEditPermissions,
  onResetPassword,
  onToggleActive,
  busyId,
  covered,
}: {
  seller: Staff;
  onClose: () => void;
  onEditPermissions: (s: Staff) => void;
  onResetPassword: (s: Staff) => void;
  onToggleActive: (s: Staff) => void;
  busyId: number | null;
  /** Another dialog is open on top: Escape belongs to that one. */
  covered: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const [sales, setSales] = useState<SellerSaleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [salesError, setSalesError] = useState<string | null>(null);
  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptData | null>(null);
  const [loadingReceipt, setLoadingReceipt] = useState(false);

  const fetchSales = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const res = await api.get<{ sales: SellerSaleItem[] }>(`/reports/sales/list?seller_id=${seller.id}&limit=50`, {
          timeout: 4000,
        });
        setSales(Array.isArray(res?.sales) ? res.sales : []);
        setSalesError(null);
      } catch (err: any) {
        if (shouldFallBackOffline(err)) {
          try {
            const local = await getOfflineSalesList({ sellerId: String(seller.id), limit: 50, offset: 0 });
            setSales(local.sales as any);
            setSalesError(null);
            return;
          } catch {}
        }
        if (!quiet) setSalesError(err?.message || t('staff.salesLoadFailed'));
      } finally {
        setLoading(false);
      }
    },
    [seller.id, t]
  );

  useEffect(() => {
    fetchSales();
    // New sales appear without a reload while the panel is open.
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') fetchSales(true);
    }, 10000);
    return () => clearInterval(interval);
  }, [fetchSales]);

  async function openReceipt(saleId: number) {
    if (loadingReceipt) return;
    setLoadingReceipt(true);
    try {
      const matchedRow: any = sales.find((s) => s.id === saleId);
      let detail: any;
      if (saleId <= 0 && matchedRow?.local_id) {
        detail = await getOfflineSaleDetail(matchedRow.local_id);
      } else {
        try {
          detail = await api.get<any>(`/reports/sales/${saleId}`, { timeout: 4000 });
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          detail = await getOfflineSaleDetail(matchedRow?.local_id || saleId);
        }
      }
      if (!detail) throw new Error(t('staff.receiptLoadFailed'));
      setSelectedReceipt({
        receipt_number: detail.receipt_number || `#${detail.id}`,
        created_at: detail.created_at,
        seller_name: detail.seller_name || seller.name,
        customer_name: detail.customer_name || undefined,
        customer_phone: detail.customer_phone || undefined,
        items: (detail.items || []).map((i: any) => ({
          product_name: i.product_name,
          quantity: Number(i.quantity),
          unit_price: Number(i.unit_price),
          subtotal: Number(i.subtotal),
        })),
        subtotal: Number(detail.subtotal ?? detail.total),
        discount: Number(detail.discount ?? 0),
        total: Number(detail.total),
        payment_method: detail.payment_method,
        amount_paid: Number(detail.amount_paid ?? detail.total),
        change: Math.max(0, Number(detail.amount_paid ?? detail.total) - Number(detail.total)),
        synced: detail.status === 'completed',
      });
    } catch (err: any) {
      toast.error(err?.message || t('staff.receiptLoadFailed'));
    } finally {
      setLoadingReceipt(false);
    }
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !selectedReceipt && !covered) onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, selectedReceipt, covered]);

  const salesCount = Number(seller.sales_count_30d) || 0;
  const totalRevenue = Number(seller.revenue_30d) || 0;
  const avgOrder = salesCount > 0 ? totalRevenue / salesCount : 0;

  return (
    <div
      className="sheet-backdrop !z-40"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="sheet sm:!max-w-xl max-h-[90vh] flex flex-col relative overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="seller-activity-title"
      >
        <div className="sticky top-0 bg-white flex items-center justify-between px-5 py-4 border-b border-black/5 z-10 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-10 h-10 rounded-2xl bg-stone-100 text-stone-700 font-display font-extrabold flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              {seller.name.slice(0, 2).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 id="seller-activity-title" className="font-display font-bold text-lg truncate leading-tight">
                  {seller.name}
                </h2>
                <RoleBadge role={seller.role} t={t} />
                <span className={seller.active ? 'badge badge-success' : 'badge badge-danger'}>
                  {seller.active ? t('staff.active') : t('staff.inactive')}
                </span>
              </div>
              {visibleEmail(seller.email) && <p className="text-xs text-ink/50 truncate">{visibleEmail(seller.email)}</p>}
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40 shrink-0" aria-label={t('common.close')}>
            <X size={20} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onToggleActive(seller)}
              disabled={busyId === seller.id}
              className={`btn-ghost !py-2 !px-3 text-xs font-semibold ${seller.active ? 'text-danger hover:bg-danger/10' : 'text-success'}`}
            >
              {busyId === seller.id ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} />}
              {seller.active ? t('staff.disableAccount') : t('staff.enableAccount')}
            </button>
            <button type="button" onClick={() => onEditPermissions(seller)} className="btn-ghost !py-2 !px-3 text-xs font-semibold">
              <ShieldCheck size={14} /> {t('staff.editLimit', { percent: Number(seller.max_discount_percent) || 0 })}
            </button>
            <button type="button" onClick={() => onResetPassword(seller)} className="btn-ghost !py-2 !px-3 text-xs font-semibold">
              <KeyRound size={14} /> {t('staff.resetPassword')}
            </button>
          </div>

          <section aria-labelledby="seller-30d">
            <h3 id="seller-30d" className="meta-label mb-2">{t('staff.last30Days')}</h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <SummaryTile label={t('staff.salesMetric')} value={String(salesCount)} />
              <SummaryTile label={t('staff.revenueMetric')} value={formatMoney(totalRevenue, { compact: true })} />
              <SummaryTile label={t('dash.averageSale')} value={formatMoney(avgOrder, { compact: true })} />
              <SummaryTile label={t('staff.lastActive')} value={lastActiveLabel(seller)} small />
            </div>
          </section>

          <section className="space-y-2" aria-labelledby="seller-sales">
            <h3 id="seller-sales" className="meta-label">{t('staff.recentSales', { count: sales.length })}</h3>

            {loading ? (
              <SkeletonCards rows={3} />
            ) : salesError ? (
              <div className="card p-5 text-center space-y-2" role="alert">
                <div className="text-xs text-danger font-medium">{salesError}</div>
                <button type="button" onClick={() => fetchSales()} className="btn-secondary !py-1.5 !px-3 text-xs">
                  {t('common.retry')}
                </button>
              </div>
            ) : sales.length === 0 ? (
              <div className="card p-6 text-center text-xs text-ink/50">{t('staff.noSalesFor', { name: seller.name })}</div>
            ) : (
              <div className="card divide-y divide-black/5 max-h-[320px] overflow-y-auto">
                {sales.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => openReceipt(s.id)}
                    className="w-full flex items-center justify-between gap-3 p-3 text-left hover:bg-black/[0.02] transition"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-xs text-ink">{s.receipt_number || `#${s.id}`}</span>
                        <span className="text-[11px] text-ink/50 tabular-nums">{formatDateTime(s.created_at)}</span>
                      </div>
                      <div className="text-[11px] text-ink/60 truncate mt-0.5">
                        {s.customer_name && (
                          <span className="font-semibold text-ink/80">
                            {t('staff.customer', { name: s.customer_phone ? `${s.customer_name} (${s.customer_phone})` : s.customer_name })} ·{' '}
                          </span>
                        )}
                        <span>{t(Number(s.item_count) === 1 ? 'pos.item' : 'pos.items', { count: s.item_count })}</span> ·{' '}
                        <span>{paymentLabel(s.payment_method, t)}</span>
                        {Number(s.discount) > 0 && <span> · {t('staff.discountShort', { amount: formatMoney(s.discount) })}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-display font-extrabold text-sm text-ink-900 tabular-nums">{formatMoney(s.total)}</span>
                      <ChevronRight size={16} className="text-ink/30" />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="sticky bottom-0 bg-white border-t border-black/5 p-4 pb-safe shrink-0">
          <button type="button" onClick={onClose} className="btn-secondary w-full !py-3">
            {t('common.close')}
          </button>
        </div>

        {loadingReceipt && (
          <div className="absolute inset-0 bg-white/80 flex items-center justify-center z-20" role="status" aria-label={t('common.loading')}>
            <Loader2 size={28} className="animate-spin text-ink-900" />
          </div>
        )}
      </div>

      {selectedReceipt && (
        <ReceiptModal receipt={selectedReceipt} onClose={() => setSelectedReceipt(null)} closeLabel={t('common.close')} />
      )}
    </div>
  );
}

function SummaryTile({ label, value, small = false }: { label: string; value: string; small?: boolean }) {
  return (
    <div className="inset-well p-3 text-center min-w-0">
      <div className="text-[11px] text-ink/50 truncate">{label}</div>
      <div className={`${small ? 'text-xs font-semibold mt-1' : 'font-display font-bold text-lg'} text-ink-900 tabular-nums break-words`}>
        {value}
      </div>
    </div>
  );
}
