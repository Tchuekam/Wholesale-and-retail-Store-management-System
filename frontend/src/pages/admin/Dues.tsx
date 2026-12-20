import React, { useCallback, useEffect, useState } from 'react';
import {
  CreditCard,
  ReceiptText,
  Plus,
  Camera,
  Search,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Wallet,
  Building2,
  User,
  Trash2,
  X,
  RefreshCw,
  Boxes,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatMoney, formatDate } from '../../lib/format';
import { PageHeader, EmptyState } from '../../components/ui/Surface';
import { SkeletonList } from '../../components/ui/Skeleton';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import { useT } from '../../lib/i18n';
import { ReceiptScanner } from '../../components/ReceiptScanner';

interface DueRow {
  id: number;
  due_type: 'payable' | 'receivable';
  party_name: string;
  party_phone: string | null;
  reference: string | null;
  total_amount: string;
  amount_paid: string;
  balance_due: string;
  status: 'unpaid' | 'partial' | 'paid' | 'cancelled';
  due_date: string | null;
  note: string | null;
  payment_count: string;
  last_paid_at: string | null;
  created_at: string;
}

interface DuePayment {
  id: number;
  amount: string;
  payment_method: string;
  reference: string | null;
  note: string | null;
  paid_at: string;
  recorded_by_name: string | null;
}

interface DuesSummary {
  total_payable_open: number;
  payable_open_count: number;
  total_receivable_open: number;
  receivable_open_count: number;
  overdue_amount: number;
  overdue_count: number;
  paid_this_month: number;
}

interface ScannedReceiptRow {
  id: number;
  document_type: string;
  vendor_name: string | null;
  receipt_number: string | null;
  receipt_date: string | null;
  total_amount: string;
  amount_paid: string;
  balance_due: string;
  payment_status: string;
  image_thumbnail: string | null;
  applied_summary: any;
  created_at: string;
  created_by_name: string | null;
}

export default function Dues() {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();

  const [tab, setTab] = useState<'payable' | 'receivable' | 'receipts'>('payable');
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'overdue' | 'paid'>('open');
  const [search, setSearch] = useState('');

  const [dues, setDues] = useState<DueRow[]>([]);
  const [summary, setSummary] = useState<DuesSummary>({
    total_payable_open: 0,
    payable_open_count: 0,
    total_receivable_open: 0,
    receivable_open_count: 0,
    overdue_amount: 0,
    overdue_count: 0,
    paid_this_month: 0,
  });
  const [receipts, setReceipts] = useState<ScannedReceiptRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [payingDue, setPayingDue] = useState<DueRow | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [paymentsByDue, setPaymentsByDue] = useState<Record<number, DuePayment[]>>({});

  // Manual Add Due form state
  const [newType, setNewType] = useState<'payable' | 'receivable'>('payable');
  const [newParty, setNewParty] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newRef, setNewRef] = useState('');
  const [newTotal, setNewTotal] = useState('');
  const [newPaid, setNewPaid] = useState('');
  const [newDueDate, setNewDueDate] = useState('');
  const [newNote, setNewNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Payment modal state
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'cash' | 'momo' | 'om' | 'card' | 'other'>('cash');
  const [payRef, setPayRef] = useState('');
  const [payNote, setPayNote] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (tab === 'payable' || tab === 'receivable') qs.set('type', tab);
      qs.set('status', statusFilter);
      if (search.trim()) qs.set('q', search.trim());

      const [duesRes, rcptsRes] = await Promise.all([
        api.get<{ dues: DueRow[]; summary: DuesSummary }>(`/dues?${qs.toString()}`, { timeout: 8000 }),
        api.get<{ receipts: ScannedReceiptRow[] }>('/vision/receipts?limit=50', { timeout: 8000 }).catch(() => ({ receipts: [] })),
      ]);

      setDues(Array.isArray(duesRes?.dues) ? duesRes.dues : []);
      if (duesRes?.summary) setSummary(duesRes.summary);
      setReceipts(Array.isArray(rcptsRes?.receipts) ? rcptsRes.receipts : []);
    } catch (err: any) {
      toast.error(err?.message || 'Could not load dues');
    } finally {
      setLoading(false);
    }
  }, [tab, statusFilter, search, toast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function toggleHistory(dueId: number) {
    if (expandedId === dueId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(dueId);
    if (!paymentsByDue[dueId]) {
      try {
        const detail = await api.get<{ payments: DuePayment[] }>(`/dues/${dueId}`, { timeout: 6000 });
        setPaymentsByDue((prev) => ({ ...prev, [dueId]: detail.payments || [] }));
      } catch {
        // ignore
      }
    }
  }

  async function handleCreateDue(e: React.FormEvent) {
    e.preventDefault();
    if (!newParty.trim() || !(Number(newTotal) > 0)) return;
    setSubmitting(true);
    try {
      await api.post('/dues', {
        due_type: newType,
        party_name: newParty.trim(),
        party_phone: newPhone.trim() || null,
        reference: newRef.trim() || null,
        total_amount: Number(newTotal),
        amount_paid: Number(newPaid) || 0,
        due_date: newDueDate || null,
        note: newNote.trim() || null,
      });
      toast.success(t('dues.createdSuccess'));
      setAddOpen(false);
      setNewParty('');
      setNewPhone('');
      setNewRef('');
      setNewTotal('');
      setNewPaid('');
      setNewDueDate('');
      setNewNote('');
      loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Could not create due');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payingDue || !(Number(payAmount) > 0)) return;
    setSubmitting(true);
    try {
      await api.post(`/dues/${payingDue.id}/payments`, {
        amount: Number(payAmount),
        payment_method: payMethod,
        reference: payRef.trim() || null,
        note: payNote.trim() || null,
      });
      toast.success(t('dues.paymentRecorded'));
      const paidId = payingDue.id;
      setPayingDue(null);
      setPayAmount('');
      setPayRef('');
      setPayNote('');
      // Clear cached history so next expand reloads fresh payments
      setPaymentsByDue((prev) => {
        const next = { ...prev };
        delete next[paidId];
        return next;
      });
      loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to record payment');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteDue(due: DueRow) {
    const ok = await confirm({
      title: t('dues.cancelTitle'),
      message: t('dues.cancelBody', { party: due.party_name, amount: formatMoney(Number(due.balance_due)) }),
      confirmLabel: t('common.remove'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.del(`/dues/${due.id}`);
      toast.success(t('dues.deletedSuccess'));
      loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete due');
    }
  }

  function isOverdue(d: DueRow): boolean {
    if (!d.due_date || d.status === 'paid' || d.status === 'cancelled') return false;
    return d.due_date.slice(0, 10) < new Date().toISOString().slice(0, 10);
  }

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5 pb-24 md:pb-10">
      <PageHeader
        title={t('dues.title')}
        subtitle={t('dues.subtitle')}
        actions={
          <>
            <button onClick={() => setScannerOpen(true)} className="btn-success">
              <Camera size={15} /> {t('dues.snapReceipt')}
            </button>
            <button
              onClick={() => {
                setNewType(tab === 'receivable' ? 'receivable' : 'payable');
                setAddOpen(true);
              }}
              className="btn-primary"
            >
              <Plus size={15} /> {t('dues.addManual')}
            </button>
            <button onClick={loadData} className="btn-icon" aria-label="Refresh">
              <RefreshCw size={15} />
            </button>
          </>
        }
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="card p-4 space-y-1">
          <div className="meta-label flex items-center gap-1.5">
            <Building2 size={13} className="text-amber-600" /> {t('dues.kpiSupplierPayable')}
          </div>
          <div className="stat-value !text-amber-700 dark:!text-amber-400">
            {formatMoney(summary.total_payable_open)}
          </div>
          <div className="text-[11px] text-stone-400 tabular-nums">
            {summary.payable_open_count} {t('dues.openAccounts')}
          </div>
        </div>

        <div className="card p-4 space-y-1">
          <div className="meta-label flex items-center gap-1.5">
            <User size={13} className="text-royal-600" /> {t('dues.kpiCustomerReceivable')}
          </div>
          <div className="stat-value !text-royal-700 dark:!text-royal-400">
            {formatMoney(summary.total_receivable_open)}
          </div>
          <div className="text-[11px] text-stone-400 tabular-nums">
            {summary.receivable_open_count} {t('dues.openAccounts')}
          </div>
        </div>

        <div className="card p-4 space-y-1">
          <div className="meta-label flex items-center gap-1.5">
            <AlertTriangle size={13} className={summary.overdue_count > 0 ? 'text-rose-600' : 'text-stone-400'} />
            {t('dues.kpiOverdue')}
          </div>
          <div className={`stat-value ${summary.overdue_count > 0 ? '!text-rose-600' : ''}`}>
            {formatMoney(summary.overdue_amount)}
          </div>
          <div className="text-[11px] text-stone-400 tabular-nums">
            {summary.overdue_count} {t('dues.overdueItems')}
          </div>
        </div>

        <div className="card p-4 space-y-1">
          <div className="meta-label flex items-center gap-1.5">
            <CheckCircle2 size={13} className="text-emerald-600" /> {t('dues.kpiSettledMonth')}
          </div>
          <div className="stat-value !text-emerald-700 dark:!text-emerald-400">
            {formatMoney(summary.paid_this_month)}
          </div>
          <div className="text-[11px] text-stone-400 tabular-nums">
            {receipts.length} {t('dues.receiptsArchived')}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1.5 overflow-x-auto scrollbar-none">
          <button
            onClick={() => setTab('payable')}
            className={tab === 'payable' ? 'chip-on' : 'chip-off'}
          >
            <Building2 size={14} /> {t('dues.payables')} ({summary.payable_open_count})
          </button>
          <button
            onClick={() => setTab('receivable')}
            className={tab === 'receivable' ? 'chip-on' : 'chip-off'}
          >
            <User size={14} /> {t('dues.receivables')} ({summary.receivable_open_count})
          </button>
          <button
            onClick={() => setTab('receipts')}
            className={tab === 'receipts' ? 'chip-on' : 'chip-off'}
          >
            <ReceiptText size={14} /> {t('dues.scannedReceipts')} ({receipts.length})
          </button>
        </div>

        {tab !== 'receipts' && (
          <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial justify-end">
            <div className="relative flex-1 sm:w-56">
              <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('dues.searchPlaceholder')}
                className="pill-search"
              />
            </div>
            <div className="flex gap-1">
              {(['open', 'overdue', 'paid', 'all'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1.5 rounded-full text-[11px] font-semibold transition ${
                    statusFilter === st
                      ? 'bg-stone-900 text-white'
                      : 'bg-white dark:bg-stone-900 text-stone-500 border border-stone-200/80'
                  }`}
                >
                  {t(`dues.filter_${st}` as any)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Main Content */}
      {loading ? (
        <SkeletonList rows={5} />
      ) : tab === 'receipts' ? (
        receipts.length === 0 ? (
          <EmptyState
            icon={ReceiptText}
            title={t('dues.noReceiptsTitle')}
            body={t('dues.noReceiptsBody')}
            action={
              <button onClick={() => setScannerOpen(true)} className="btn-success">
                <Camera size={15} /> {t('dues.snapReceipt')}
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {receipts.map((r) => {
              const s = r.applied_summary || {};
              return (
                <div key={r.id} className="card p-4 flex gap-3.5 items-start">
                  {r.image_thumbnail ? (
                    <img
                      src={r.image_thumbnail}
                      alt={r.vendor_name || 'Receipt'}
                      className="w-16 h-20 rounded-xl object-cover border border-stone-200 shrink-0"
                    />
                  ) : (
                    <div className="w-16 h-20 rounded-xl bg-stone-100 flex items-center justify-center text-stone-400 shrink-0">
                      <ReceiptText size={22} />
                    </div>
                  )}
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-sm text-ink-900 dark:text-ink-50 truncate">
                          {r.vendor_name || 'Vendor'}
                        </div>
                        <div className="text-[11px] text-stone-400 tabular-nums">
                          {r.receipt_number ? `#${r.receipt_number} · ` : ''}
                          {r.receipt_date ? formatDate(r.receipt_date) : formatDate(r.created_at)}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-display font-bold text-sm tabular-nums text-ink-900 dark:text-ink-50">
                          {formatMoney(Number(r.total_amount) || 0)}
                        </div>
                        <span
                          className={
                            r.payment_status === 'paid'
                              ? 'badge-success text-[10px]'
                              : r.payment_status === 'partial'
                              ? 'badge-warning text-[10px]'
                              : 'badge-danger text-[10px]'
                          }
                        >
                          {r.payment_status}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {Number(s.total_units_added) > 0 && (
                        <span className="badge-success text-[10px] tabular-nums">
                          <Boxes size={10} /> +{s.total_units_added} stock
                        </span>
                      )}
                      {Number(s.expenses_total) > 0 && (
                        <span className="badge-info text-[10px] tabular-nums">
                          <Wallet size={10} /> {formatMoney(Number(s.expenses_total))} exp.
                        </span>
                      )}
                      {Number(r.balance_due) > 0 && (
                        <span className="badge-warning text-[10px] tabular-nums">
                          <CreditCard size={10} /> Due: {formatMoney(Number(r.balance_due))}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : dues.length === 0 ? (
        <EmptyState
          icon={CreditCard}
          title={t('dues.emptyTitle')}
          body={t('dues.emptyBody')}
          action={
            <button onClick={() => setScannerOpen(true)} className="btn-success">
              <Camera size={15} /> {t('dues.snapReceipt')}
            </button>
          }
        />
      ) : (
        <div className="space-y-2.5">
          {dues.map((d) => {
            const total = Number(d.total_amount) || 0;
            const paid = Number(d.amount_paid) || 0;
            const balance = Number(d.balance_due) || 0;
            const pct = total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0;
            const overdue = isOverdue(d);
            const expanded = expandedId === d.id;

            return (
              <div key={d.id} className="card p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display font-bold text-sm sm:text-base text-ink-900 dark:text-ink-50">
                        {d.party_name}
                      </span>
                      {d.status === 'paid' ? (
                        <span className="badge-success">{t('dues.statusPaid')}</span>
                      ) : overdue ? (
                        <span className="badge-danger">
                          <AlertTriangle size={10} /> {t('dues.statusOverdue')}
                        </span>
                      ) : d.status === 'partial' ? (
                        <span className="badge-warning">{t('dues.statusPartial')}</span>
                      ) : (
                        <span className="badge-neutral">{t('dues.statusUnpaid')}</span>
                      )}
                      {d.reference && <span className="text-[11px] font-mono text-stone-400">#{d.reference}</span>}
                    </div>
                    <div className="text-xs text-stone-500 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      {d.party_phone && <span>{d.party_phone}</span>}
                      {d.due_date && (
                        <span className={`inline-flex items-center gap-1 ${overdue ? 'text-rose-600 font-semibold' : ''}`}>
                          <Clock size={11} /> {t('dues.dueOn', { date: formatDate(d.due_date) })}
                        </span>
                      )}
                      {d.note && <span className="truncate max-w-xs text-stone-400">{d.note}</span>}
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="text-[11px] text-stone-400">{t('dues.balanceRemaining')}</div>
                    <div
                      className={`font-display font-extrabold text-lg tabular-nums ${
                        balance > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-600'
                      }`}
                    >
                      {formatMoney(balance)}
                    </div>
                    <div className="text-[11px] text-stone-400 tabular-nums">
                      {formatMoney(paid)} / {formatMoney(total)}
                    </div>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="h-1.5 rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      d.status === 'paid' ? 'bg-emerald-500' : 'bg-amber-500'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => toggleHistory(d.id)}
                    className="text-xs font-semibold text-stone-500 hover:text-ink-900 inline-flex items-center gap-1"
                  >
                    {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    {t('dues.paymentHistory', { count: Number(d.payment_count) || 0 })}
                  </button>

                  <div className="flex items-center gap-2">
                    {balance > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setPayingDue(d);
                          setPayAmount(String(balance));
                          setPayMethod('cash');
                        }}
                        className="btn-primary !min-h-[36px] !px-3.5"
                      >
                        <Wallet size={13} /> {t('dues.recordPayment')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteDue(d)}
                      className="w-9 h-9 rounded-xl text-stone-400 hover:text-danger hover:bg-danger-soft flex items-center justify-center"
                      aria-label="Delete due"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="inset-well space-y-2 animate-fade-in">
                    {(paymentsByDue[d.id] || []).length === 0 ? (
                      <div className="text-xs text-stone-400 text-center py-2">{t('dues.noPaymentsYet')}</div>
                    ) : (
                      <ul className="divide-y divide-stone-200/60 dark:divide-stone-800 text-xs">
                        {(paymentsByDue[d.id] || []).map((pm) => (
                          <li key={pm.id} className="py-2 flex items-center justify-between gap-2">
                            <div>
                              <span className="font-bold tabular-nums text-emerald-700">
                                +{formatMoney(Number(pm.amount))}
                              </span>
                              <span className="text-stone-400 ml-2 uppercase text-[10px] font-semibold">
                                {pm.payment_method}
                              </span>
                              {pm.note && <span className="text-stone-500 ml-2">{pm.note}</span>}
                            </div>
                            <span className="text-[11px] text-stone-400 tabular-nums">{formatDate(pm.paid_at)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ---- RECORD PAYMENT MODAL ---- */}
      {payingDue && (
        <div className="sheet-backdrop" onClick={() => setPayingDue(null)}>
          <form onSubmit={handleRecordPayment} className="sheet p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div>
                <h3 className="section-title">{t('dues.recordPayment')}</h3>
                <p className="text-xs text-stone-400">
                  {payingDue.party_name} · {t('dues.balanceRemaining')}: {formatMoney(Number(payingDue.balance_due))}
                </p>
              </div>
              <button type="button" onClick={() => setPayingDue(null)} className="btn-icon">
                <X size={16} />
              </button>
            </div>

            <div>
              <label className="label">{t('dues.paymentAmount')}</label>
              <input
                type="number"
                inputMode="decimal"
                required
                min="1"
                max={Number(payingDue.balance_due)}
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="input font-display font-bold text-lg tabular-nums"
                autoFocus
              />
              <div className="flex gap-1.5 mt-2">
                {[0.25, 0.5, 1].map((frac) => {
                  const val = Math.round(Number(payingDue.balance_due) * frac);
                  return (
                    <button
                      key={frac}
                      type="button"
                      onClick={() => setPayAmount(String(val))}
                      className="chip-off !min-h-[30px] !px-2.5 !text-[11px]"
                    >
                      {frac === 1 ? 'Full' : `${frac * 100}%`} ({formatMoney(val)})
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="label">{t('pos.paymentMethod')}</label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value as any)}
                  className="input text-xs"
                >
                  <option value="cash">Cash</option>
                  <option value="momo">MTN MoMo</option>
                  <option value="om">Orange Money</option>
                  <option value="card">Card / Bank</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label className="label">Reference</label>
                <input
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="Optional"
                  className="input text-xs"
                />
              </div>
            </div>

            <div>
              <label className="label">Note</label>
              <input
                type="text"
                value={payNote}
                onChange={(e) => setPayNote(e.target.value)}
                placeholder="Optional settlement note"
                className="input text-xs"
              />
            </div>

            <button type="submit" disabled={submitting} className="btn-success w-full !min-h-[48px]">
              {submitting ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
              {t('dues.confirmPayment')}
            </button>
          </form>
        </div>
      )}

      {/* ---- MANUAL ADD DUE MODAL ---- */}
      {addOpen && (
        <div className="sheet-backdrop" onClick={() => setAddOpen(false)}>
          <form onSubmit={handleCreateDue} className="sheet p-5 space-y-3.5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="section-title">{t('dues.addManual')}</h3>
              <button type="button" onClick={() => setAddOpen(false)} className="btn-icon">
                <X size={16} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setNewType('payable')}
                className={`py-2 rounded-xl text-xs font-semibold border ${
                  newType === 'payable' ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-stone-600 border-stone-200'
                }`}
              >
                {t('dues.payables')}
              </button>
              <button
                type="button"
                onClick={() => setNewType('receivable')}
                className={`py-2 rounded-xl text-xs font-semibold border ${
                  newType === 'receivable' ? 'bg-royal-600 text-white border-royal-600' : 'bg-white text-stone-600 border-stone-200'
                }`}
              >
                {t('dues.receivables')}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="col-span-2">
                <label className="label">{newType === 'payable' ? t('receiptScan.vendorName') : t('receiptScan.customerName')}</label>
                <input type="text" required value={newParty} onChange={(e) => setNewParty(e.target.value)} className="input" />
              </div>
              <div>
                <label className="label">{t('receiptScan.totalBilled')}</label>
                <input type="number" required min="1" value={newTotal} onChange={(e) => setNewTotal(e.target.value)} className="input tabular-nums font-bold" />
              </div>
              <div>
                <label className="label">{t('receiptScan.amountPaidNow')}</label>
                <input type="number" min="0" value={newPaid} onChange={(e) => setNewPaid(e.target.value)} placeholder="0" className="input tabular-nums" />
              </div>
              <div>
                <label className="label">Phone</label>
                <input type="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} className="input text-xs" />
              </div>
              <div>
                <label className="label">{t('receiptScan.dueDateOptional')}</label>
                <input type="date" value={newDueDate} onChange={(e) => setNewDueDate(e.target.value)} className="input text-xs" />
              </div>
              <div className="col-span-2">
                <label className="label">Reference / Note</label>
                <input type="text" value={newNote} onChange={(e) => setNewNote(e.target.value)} placeholder="Invoice # or note" className="input text-xs" />
              </div>
            </div>

            <button type="submit" disabled={submitting} className="btn-primary w-full !min-h-[46px]">
              {submitting ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
              {t('common.save')}
            </button>
          </form>
        </div>
      )}

      {/* ---- SMART RECEIPT SCANNER MODAL ---- */}
      {scannerOpen && (
        <ReceiptScanner
          onClose={() => setScannerOpen(false)}
          onCommitted={() => {
            loadData();
          }}
        />
      )}
    </div>
  );
}
