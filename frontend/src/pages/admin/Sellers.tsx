import React, { useCallback, useEffect, useState } from 'react';
import {
  Plus, X, Power, KeyRound, Loader2, Users, Percent, ShieldCheck, Copy, Check,
  Activity, Eye, ReceiptText, ChevronRight, RefreshCw, UserCheck, Calendar
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { formatMoney, formatDate, formatDateTime, paymentLabel } from '../../lib/format';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import { SkeletonCards } from '../../components/ui/Skeleton';
import { ReceiptModal } from '../../components/Receipt';
import type { ReceiptData } from '../../lib/receipt';
import { useT } from '../../lib/i18n';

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
      const data = await api.get<Staff[]>('/auth/sellers');
      setStaff(Array.isArray(data) ? data : []);
    } catch (err: any) {
      if (!quiet) setError(err.message || 'Could not load staff');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        load(true);
      }
    }, 6000);
    return () => clearInterval(timer);
  }, [load]);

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
      toast.error(err.message || 'Could not update that account');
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

      {error && (
        <div className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5 flex items-center justify-between gap-3">
          {error}
          <button onClick={() => setError(null)} aria-label="Dismiss">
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
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-sm group-hover:text-royal-600 transition flex items-center gap-1.5">
                      {s.name}
                      <ChevronRight size={14} className="text-ink/30 opacity-0 group-hover:opacity-100 transition" />
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase rounded-full px-2 py-0.5 ${
                        s.role === 'manager' ? 'bg-royal-100 text-royal-600' : 'bg-ink/[0.06] text-ink/50'
                      }`}
                    >
                      {s.role === 'manager' ? t('staff.roleManager') : t('staff.roleSeller')}
                    </span>
                    {!s.active && (
                      <span className="text-[10px] font-bold uppercase rounded-full px-2 py-0.5 bg-danger/10 text-danger">
                        {t('staff.inactive')}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-ink/40 truncate mt-0.5">{s.email}</div>
                </button>
                <button
                  onClick={() => toggleActive(s)}
                  disabled={busyId === s.id}
                  className={`btn-icon shrink-0 ${s.active ? 'text-ink/50' : 'text-royal-600'}`}
                  title={s.active ? 'Disable account' : 'Enable account'}
                  aria-label={s.active ? `Disable ${s.name}` : `Enable ${s.name}`}
                >
                  {busyId === s.id ? <Loader2 size={16} className="animate-spin" /> : <Power size={16} />}
                </button>
              </div>

              {/* Activity */}
              <div
                onClick={() => setSelectedSellerId(s.id)}
                className="grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-black/5 text-center cursor-pointer hover:bg-black/[0.01] rounded-lg transition"
              >
                <Metric label={t('staff.salesMetric')} value={s.sales_count_30d || '0'} />
                <Metric label={t('staff.revenueMetric')} value={formatMoney(s.revenue_30d || 0, { compact: true })} />
                <Metric
                  label={t('staff.lastActive')}
                  value={s.last_sale_at ? formatDate(s.last_sale_at) : s.last_login_at ? formatDate(s.last_login_at) : '—'}
                />
              </div>

              <div className="flex items-center gap-2 mt-3 pt-3 border-t border-black/5 flex-wrap">
                <span className="text-xs text-ink/40 flex items-center gap-1 mr-auto">
                  <Percent size={12} />
                  {Number(s.max_discount_percent) > 0
                    ? t('staff.mayDiscount', { percent: Number(s.max_discount_percent) })
                    : t('staff.noDiscounts')}
                </span>
                <button
                  onClick={() => setSelectedSellerId(s.id)}
                  className="btn-secondary !py-1.5 !px-2.5 text-xs font-semibold text-royal-600 flex items-center gap-1"
                >
                  <Activity size={14} /> View Activity
                </button>
                <button onClick={() => setEditing(s)} className="btn-ghost !py-1.5 !px-2.5 text-xs">
                  <ShieldCheck size={14} /> {t('staff.permissions')}
                </button>
                <button
                  onClick={() => setResetting(s)}
                  className="btn-ghost !py-1.5 !px-2.5 text-xs"
                  title={t('staff.resetPassword')}
                  aria-label={`Reset password for ${s.name}`}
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
            toast.success(`${name} can now sign in`);
            load(true);
          }}
        />
      )}

      {editing && (
        <PermissionsModal
          staff={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            toast.success(`Permissions updated for ${editing.name}`);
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
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-ink/40 truncate">{label}</div>
      <div className="font-semibold text-sm tabular-nums truncate">{value}</div>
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
  value,
  onChange,
  label = 'Temporary password',
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
}) {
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
      <label className="label">{label}</label>
      <div className="flex gap-2">
        <input type="text" className="input font-mono" value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" onClick={copy} disabled={!value} className="btn-ghost shrink-0 !px-3" title="Copy">
          {copied ? <Check size={16} className="text-royal-600" /> : <Copy size={16} />}
        </button>
      </div>
      <button type="button" onClick={() => onChange(suggestPassword())} className="text-xs font-semibold text-royal-600 mt-1.5">
        Suggest a password
      </button>
    </div>
  );
}

function AddStaffModal({ onClose, onAdded }: { onClose: () => void; onAdded: (name: string) => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(suggestPassword);
  const [pin, setPin] = useState('1234');
  const [role, setRole] = useState<'seller' | 'manager'>('seller');
  const [discount, setDiscount] = useState('0');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError('Name is required.');
    if (!email.trim()) return setError('Email is required.');
    if (password.length < 6) return setError('Password must be at least 6 characters.');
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
      setError(err.message || 'Could not create that account');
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
      <form onSubmit={handleSubmit} className="sheet sm:!max-w-sm" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-white dark:bg-ink-950 flex items-center justify-between px-5 py-4 border-b border-black/5 dark:border-ink-800 z-10">
          <h2 className="font-display font-bold text-lg">Add staff</h2>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {error && <div className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5">{error}</div>}

          <div>
            <label className="label">Full name</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
          <div>
            <label className="label">Email</label>
            <input
              type="email"
              inputMode="email"
              className="input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div>
            <label className="label">Role</label>
            <div className="grid grid-cols-2 gap-1.5">
              <RoleButton active={role === 'seller'} onClick={() => setRole('seller')} title="Seller" hint="Till only" />
              <RoleButton
                active={role === 'manager'}
                onClick={() => setRole('manager')}
                title="Manager"
                hint="Stock & reports"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 xs:grid-cols-2 gap-2">
            <div>
              <label className="label">Quick PIN (4 digits)</label>
              <input
                type="text"
                maxLength={6}
                inputMode="numeric"
                className="input font-mono text-center tracking-widest"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="1234"
              />
            </div>
            <div>
              <label className="label">Discount limit (%)</label>
              <input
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

          <PasswordField value={password} onChange={setPassword} />
          <p className="text-xs text-ink/40 -mt-1">Share password or PIN with them for quick till sign-in.</p>
        </div>

        <div className="sticky bottom-0 bg-white dark:bg-ink-950 border-t border-black/5 dark:border-ink-800 p-4 pb-safe">
          <button type="submit" disabled={saving} className="btn-primary w-full !py-3.5">
            {saving && <Loader2 size={16} className="animate-spin" />}
            {saving ? 'Creating…' : 'Create account'}
          </button>
        </div>
      </form>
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
      onClick={onClick}
      className={`rounded-xl py-2.5 px-3 text-left transition active:scale-95 ${
        active ? 'bg-royal-600 text-white' : 'bg-black/5 dark:bg-ink-900 text-ink/60'
      }`}
    >
      <div className="text-sm font-semibold">{title}</div>
      <div className={`text-[11px] ${active ? 'text-white/70' : 'text-ink/40'}`}>{hint}</div>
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
  const [role, setRole] = useState<'seller' | 'manager'>(staff.role);
  const [discount, setDiscount] = useState(String(Number(staff.max_discount_percent) || 0));
  const [pin, setPin] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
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
      setError(err.message || 'Could not save permissions');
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
      <form onSubmit={handleSubmit} className="sheet sm:!max-w-sm" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-black/5 dark:border-ink-800">
          <h2 className="font-display font-bold text-lg truncate pr-2">{staff.name}</h2>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {error && <div className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5">{error}</div>}

          <div>
            <label className="label">Role</label>
            <div className="grid grid-cols-2 gap-1.5">
              <RoleButton active={role === 'seller'} onClick={() => setRole('seller')} title="Seller" hint="Till only" />
              <RoleButton
                active={role === 'manager'}
                onClick={() => setRole('manager')}
                title="Manager"
                hint="Stock & reports"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 xs:grid-cols-2 gap-2">
            <div>
              <label className="label">Update PIN</label>
              <input
                type="text"
                maxLength={6}
                inputMode="numeric"
                className="input font-mono text-center tracking-widest"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="New PIN"
              />
            </div>
            <div>
              <label className="label">Discount limit (%)</label>
              <input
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
        </div>

        <div className="border-t border-black/5 dark:border-ink-800 p-4 pb-safe">
          <button type="submit" disabled={saving} className="btn-primary w-full !py-3.5">
            {saving && <Loader2 size={16} className="animate-spin" />}
            {saving ? 'Saving…' : 'Save permissions'}
          </button>
        </div>
      </form>
    </div>
  );
}

function ResetPasswordModal({ staff, onClose }: { staff: Staff; onClose: () => void }) {
  const [password, setPassword] = useState(suggestPassword);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.post(`/auth/sellers/${staff.id}/password`, { password });
      setDone(true);
    } catch (err: any) {
      setError(err.message || 'Could not reset the password');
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
      <form onSubmit={handleSubmit} className="sheet sm:!max-w-sm" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-black/5">
          <h2 className="font-display font-bold text-lg truncate pr-2">Reset password</h2>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {error && <div className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5">{error}</div>}

          {done ? (
            <div className="text-center py-4">
              <div className="w-11 h-11 rounded-full bg-royal-100 text-royal-600 flex items-center justify-center mx-auto mb-3">
                <Check size={20} />
              </div>
              <div className="font-semibold text-sm mb-1">Password reset</div>
              <p className="text-sm text-ink/50 mb-3">Give {staff.name} this password:</p>
              <div className="font-mono text-base font-bold bg-black/5 rounded-xl py-3 px-4 select-all break-all">
                {password}
              </div>
              <p className="text-xs text-ink/40 mt-3">
                They must sign in online once with it before the device can be used offline again.
              </p>
            </div>
          ) : (
            <>
              <p className="text-sm text-ink/60">
                Set a new password for <span className="font-semibold text-ink">{staff.name}</span>. Their current
                password stops working immediately.
              </p>
              <PasswordField value={password} onChange={setPassword} label="New password" />
            </>
          )}
        </div>

        <div className="border-t border-black/5 p-4 pb-safe">
          {done ? (
            <button type="button" onClick={onClose} className="btn-primary w-full !py-3.5">
              Done
            </button>
          ) : (
            <button type="submit" disabled={saving} className="btn-danger w-full !py-3.5">
              {saving && <Loader2 size={16} className="animate-spin" />}
              {saving ? 'Resetting…' : 'Reset password'}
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
}: {
  seller: Staff;
  onClose: () => void;
  onEditPermissions: (s: Staff) => void;
  onResetPassword: (s: Staff) => void;
  onToggleActive: (s: Staff) => void;
  busyId: number | null;
}) {
  const toast = useToast();
  const [sales, setSales] = useState<SellerSaleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [salesError, setSalesError] = useState<string | null>(null);
  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptData | null>(null);
  const [loadingReceipt, setLoadingReceipt] = useState(false);

  const fetchSales = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    else setRefreshing(true);
    try {
      const res = await api.get<{ sales: SellerSaleItem[] }>(`/reports/sales/list?seller_id=${seller.id}&limit=50`);
      setSales(res.sales || []);
      setSalesError(null);
    } catch (err: any) {
      if (!quiet) setSalesError(err?.message || 'Could not load transactions');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [seller.id]);

  useEffect(() => {
    fetchSales();
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchSales(true);
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [fetchSales]);

  async function openReceipt(saleId: number) {
    setLoadingReceipt(true);
    try {
      const detail = await api.get<any>(`/reports/sales/${saleId}`);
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
        synced: true,
      });
    } catch (err: any) {
      toast.error(err?.message || 'Could not load receipt');
    } finally {
      setLoadingReceipt(false);
    }
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !selectedReceipt) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, selectedReceipt]);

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
      >
        {/* Header */}
        <div className="sticky top-0 bg-white flex items-center justify-between px-5 py-4 border-b border-black/5 z-10 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-royal-50 text-royal-600 font-display font-extrabold flex items-center justify-center shrink-0">
              {seller.name.slice(0, 2).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-display font-bold text-lg truncate leading-tight">{seller.name}</h2>
                <span
                  className={`text-[10px] font-bold uppercase rounded-full px-2 py-0.5 ${
                    seller.role === 'manager' ? 'bg-royal-100 text-royal-600' : 'bg-ink/[0.06] text-ink/50'
                  }`}
                >
                  {seller.role}
                </span>
                <span
                  className={`text-[10px] font-bold uppercase rounded-full px-2 py-0.5 ${
                    seller.active ? 'bg-emerald-50 text-emerald-600' : 'bg-danger/10 text-danger'
                  }`}
                >
                  {seller.active ? 'Active' : 'Disabled'}
                </span>
              </div>
              <p className="text-xs text-ink/40 truncate">{seller.email}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40 shrink-0" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Admin Controls */}
          <div className="bg-canvas rounded-2xl p-3 border border-black/5 space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-ink/40">Seller Control Panel</div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onToggleActive(seller)}
                disabled={busyId === seller.id}
                className={`btn-ghost !py-2 !px-3 text-xs font-semibold ${
                  seller.active ? 'text-danger hover:bg-danger/10' : 'text-emerald-600 hover:bg-emerald-50'
                }`}
              >
                {busyId === seller.id ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} />}
                {seller.active ? 'Disable Account' : 'Enable Account'}
              </button>
              <button
                type="button"
                onClick={() => onEditPermissions(seller)}
                className="btn-ghost !py-2 !px-3 text-xs font-semibold text-royal-600"
              >
                <ShieldCheck size={14} /> Edit Limit ({Number(seller.max_discount_percent)}% discount)
              </button>
              <button
                type="button"
                onClick={() => onResetPassword(seller)}
                className="btn-ghost !py-2 !px-3 text-xs font-semibold text-ink/70"
              >
                <KeyRound size={14} /> Reset Password
              </button>
            </div>
          </div>

          {/* Performance Summary Grid */}
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-ink/40 mb-2">
              Seller Performance Summary
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div className="card p-3">
                <div className="text-[11px] text-ink/40">Total Sales</div>
                <div className="font-display font-bold text-lg text-ink tabular-nums">{salesCount}</div>
              </div>
              <div className="card p-3">
                <div className="text-[11px] text-ink/40">Revenue</div>
                <div className="font-display font-bold text-lg text-royal-600 tabular-nums">
                  {formatMoney(totalRevenue, { compact: true })}
                </div>
              </div>
              <div className="card p-3">
                <div className="text-[11px] text-ink/40">Avg Ticket</div>
                <div className="font-display font-bold text-lg text-ink tabular-nums">
                  {formatMoney(avgOrder, { compact: true })}
                </div>
              </div>
              <div className="card p-3">
                <div className="text-[11px] text-ink/40">Last Active</div>
                <div className="font-semibold text-xs text-ink truncate mt-1">
                  {seller.last_sale_at ? formatDate(seller.last_sale_at) : 'No sales'}
                </div>
              </div>
            </div>
          </div>

          {/* Real-time Sales Feed */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Activity size={14} className="text-royal-600" />
                <span className="text-[11px] font-bold uppercase tracking-wider text-ink/50">
                  Live Transactions ({sales.length})
                </span>
              </div>
              {refreshing && (
                <span className="text-[11px] text-royal-600 flex items-center gap-1 animate-pulse font-medium">
                  <RefreshCw size={12} className="animate-spin" /> Syncing live…
                </span>
              )}
            </div>

            {loading ? (
              <SkeletonCards rows={3} />
            ) : salesError ? (
              <div className="card p-5 text-center space-y-2">
                <div className="text-xs text-danger font-medium">{salesError}</div>
                <button type="button" onClick={() => fetchSales()} className="btn-secondary !py-1.5 !px-3 text-xs">
                  Retry
                </button>
              </div>
            ) : sales.length === 0 ? (
              <div className="card p-6 text-center text-xs text-ink/40">
                No transactions recorded for {seller.name} yet.
              </div>
            ) : (
              <div className="card divide-y divide-black/5 max-h-[320px] overflow-y-auto">
                {sales.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => openReceipt(s.id)}
                    className="w-full flex items-center justify-between gap-3 p-3 text-left hover:bg-royal-50/50 transition active:scale-[0.99]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-xs text-ink">{s.receipt_number || `#${s.id}`}</span>
                        <span className="text-[11px] text-ink/40 tabular-nums">{formatDateTime(s.created_at)}</span>
                      </div>
                      <div className="text-[11px] text-ink/50 truncate mt-0.5">
                        {s.customer_name ? (
                          <span className="font-semibold text-ink/80">Client: {s.customer_name} {s.customer_phone ? `(${s.customer_phone})` : ''} · </span>
                        ) : null}
                        <span>{s.item_count} items</span> · <span>{paymentLabel(s.payment_method)}</span>
                        {Number(s.discount) > 0 && <span> · rem. {formatMoney(s.discount)}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-display font-extrabold text-sm text-royal-700 tabular-nums">
                        {formatMoney(s.total)}
                      </span>
                      <ChevronRight size={16} className="text-ink/30" />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="sticky bottom-0 bg-white border-t border-black/5 p-4 pb-safe shrink-0">
          <button type="button" onClick={onClose} className="btn-secondary w-full !py-3">
            Close
          </button>
        </div>

        {loadingReceipt && (
          <div className="absolute inset-0 bg-white/80 backdrop-blur-sm flex items-center justify-center z-20">
            <Loader2 size={28} className="animate-spin text-royal-600" />
          </div>
        )}
      </div>

      {selectedReceipt && (
        <ReceiptModal receipt={selectedReceipt} onClose={() => setSelectedReceipt(null)} closeLabel="Close" />
      )}
    </div>
  );
}
