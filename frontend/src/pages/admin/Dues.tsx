import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  WifiOff,
  Link2,
  Copy,
  ExternalLink,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { api, shouldFallBackOffline } from '../../lib/api';
import { db } from '../../db/dexie';
import {
  getOfflineDues,
  saveOfflineDue,
  recordOfflineDuePayment,
  deleteOfflineDue,
  getOfflineDuePayments,
  cacheOnlineDues,
} from '../../lib/offlineData';
import { formatMoney, formatDate, localIsoDate, paymentLabel } from '../../lib/format';
import { PageHeader, EmptyState } from '../../components/ui/Surface';
import { SkeletonList } from '../../components/ui/Skeleton';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import { useT, type Translate, type TranslationKey } from '../../lib/i18n';
import { ReceiptScanner } from '../../components/ReceiptScanner';
import { useLiveRefresh } from '../../lib/liveSync';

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

type Tab = 'payable' | 'receivable' | 'receipts';
type StatusFilter = 'open' | 'overdue' | 'paid' | 'all';
type PaymentMethod = 'cash' | 'momo' | 'om' | 'card' | 'other';

const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'momo', 'om', 'card', 'other'];
const STATUS_FILTERS: { value: StatusFilter; label: TranslationKey }[] = [
  { value: 'open', label: 'dues.filter_open' },
  { value: 'overdue', label: 'dues.filter_overdue' },
  { value: 'paid', label: 'dues.filter_paid' },
  { value: 'all', label: 'dues.filter_all' },
];
const SEARCH_DELAY_MS = 300;

const EMPTY_SUMMARY: DuesSummary = {
  total_payable_open: 0,
  payable_open_count: 0,
  total_receivable_open: 0,
  receivable_open_count: 0,
  overdue_amount: 0,
  overdue_count: 0,
  paid_this_month: 0,
};

/** Past its due date and not yet settled, judged by the calendar where the owner is. */
function isOverdue(d: DueRow): boolean {
  if (!d.due_date || d.status === 'paid' || d.status === 'cancelled') return false;
  return d.due_date.slice(0, 10) < localIsoDate();
}

/**
 * Notes the server writes itself are stored in English; show them in the
 * owner's language. Anything a person typed is shown as typed.
 */
function noteText(note: string | null, t: Translate): string | null {
  if (!note) return null;
  if (note === 'Initial payment') return t('dues.initialPayment');
  if (note.startsWith('Auto-logged from scanned ')) return t('dues.fromScannedReceipt');
  return note;
}

function receiptStatusBadge(status: string, t: Translate) {
  if (status === 'paid') return <span className="badge-success text-[10px]">{t('dues.statusPaid')}</span>;
  if (status === 'partial') return <span className="badge-warning text-[10px]">{t('dues.statusPartial')}</span>;
  return <span className="badge-danger text-[10px]">{t('dues.statusUnpaid')}</span>;
}

export default function Dues() {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();

  const [tab, setTab] = useState<Tab>('payable');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('open');
  const [query, setQuery] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  const [dues, setDues] = useState<DueRow[]>([]);
  const [summary, setSummary] = useState<DuesSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);

  const [receipts, setReceipts] = useState<ScannedReceiptRow[]>([]);
  const [receiptsLoading, setReceiptsLoading] = useState(true);
  const [receiptsError, setReceiptsError] = useState<string | null>(null);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [payingDue, setPayingDue] = useState<DueRow | null>(null);
  const [payLinkModal, setPayLinkModal] = useState<{
    due: DueRow;
    url: string;
    whatsappUrl: string | null;
    gatewayId: string;
  } | null>(null);
  const [linkBusyId, setLinkBusyId] = useState<number | null>(null);
  const [checkingPayLink, setCheckingPayLink] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [paymentsByDue, setPaymentsByDue] = useState<Record<number, DuePayment[]>>({});
  const [historyState, setHistoryState] = useState<Record<number, 'loading' | 'failed'>>({});

  const requestSeq = useRef(0);

  // Wait for the owner to stop typing before asking the server.
  useEffect(() => {
    const timer = window.setTimeout(() => setSearchTerm(query.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadDues = useCallback(async (opts?: { quiet?: boolean }) => {
    const seq = ++requestSeq.current;
    if (opts?.quiet !== true) setLoading(true);
    setLoadError(null);
    try {
      const qs = new URLSearchParams();
      if (tab === 'payable' || tab === 'receivable') qs.set('type', tab);
      qs.set('status', statusFilter);
      if (searchTerm) qs.set('q', searchTerm);
      const res = await api.get<{ dues: DueRow[]; summary: DuesSummary }>(`/dues?${qs.toString()}`, { timeout: 5000 });
      if (seq !== requestSeq.current) return; // a newer search has been sent since
      const serverDues = Array.isArray(res?.dues) ? res.dues : [];
      if (!searchTerm) {
        await cacheOnlineDues(serverDues).catch(() => {});
      }
      setDues(serverDues);
      setSummary(res?.summary ?? EMPTY_SUMMARY);
      setOffline(false);
    } catch (err: any) {
      if (seq !== requestSeq.current) return;
      if (shouldFallBackOffline(err)) {
        try {
          const local = await getOfflineDues({
            type: tab === 'payable' || tab === 'receivable' ? tab : 'all',
            status: statusFilter,
            q: searchTerm,
          });
          if (seq !== requestSeq.current) return;
          setDues(local.dues as any);
          setSummary(local.summary);
          setOffline(true);
          return;
        } catch {}
      }
      setLoadError(err?.message || t('dues.loadFailed'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [tab, statusFilter, searchTerm, t]);

  const loadReceipts = useCallback(async () => {
    setReceiptsLoading(true);
    setReceiptsError(null);
    try {
      const res = await api.get<{ receipts: ScannedReceiptRow[] }>('/vision/receipts?limit=50', { timeout: 5000 });
      setReceipts(Array.isArray(res?.receipts) ? res.receipts : []);
    } catch (err: any) {
      if (shouldFallBackOffline(err)) {
        setReceipts([]);
        return;
      }
      setReceiptsError(err?.message || t('dues.receiptsLoadFailed'));
    } finally {
      setReceiptsLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadDues();
  }, [loadDues]);

  useEffect(() => {
    loadReceipts();
  }, [loadReceipts]);

  useLiveRefresh(['dues', 'sales', 'customers'], () => loadDues({ quiet: true }));

  const refreshAll = () => {
    loadDues();
    loadReceipts();
  };

  /** Payments of a due are fetched when first opened, and again after a new one. */
  async function loadHistory(dueId: number) {
    setHistoryState((prev) => ({ ...prev, [dueId]: 'loading' }));
    try {
      if (dueId < 0) {
        const localPays = await getOfflineDuePayments(dueId);
        setPaymentsByDue((prev) => ({ ...prev, [dueId]: localPays as any }));
      } else {
        try {
          const detail = await api.get<{ payments: DuePayment[] }>(`/dues/${dueId}`, { timeout: 5000 });
          setPaymentsByDue((prev) => ({ ...prev, [dueId]: detail.payments || [] }));
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          const localPays = await getOfflineDuePayments(dueId);
          setPaymentsByDue((prev) => ({ ...prev, [dueId]: localPays as any }));
        }
      }
      setHistoryState((prev) => {
        const next = { ...prev };
        delete next[dueId];
        return next;
      });
    } catch {
      setHistoryState((prev) => ({ ...prev, [dueId]: 'failed' }));
    }
  }

  function toggleHistory(dueId: number) {
    if (expandedId === dueId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(dueId);
    if (!paymentsByDue[dueId]) loadHistory(dueId);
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
      if (due.id < 0) {
        await deleteOfflineDue(due.id);
      } else {
        try {
          await api.del(`/dues/${due.id}`, { timeout: 5000 });
          await db.dues.update(due.id, { status: 'cancelled' }).catch(() => {});
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          await deleteOfflineDue(due.id);
        }
      }
      toast.success(t('dues.deletedSuccess'));
      loadDues();
    } catch (err: any) {
      toast.error(err?.message || t('dues.deleteFailed'));
    }
  }

  const listTab = tab !== 'receipts';

  return (
    <div className="space-y-5 max-w-6xl">
      <PageHeader
        title={t('dues.title')}
        subtitle={t('dues.subtitle')}
        actions={
          <>
            <button onClick={() => setScannerOpen(true)} className="btn-secondary">
              <Camera size={15} aria-hidden="true" /> {t('dues.snapReceipt')}
            </button>
            <button onClick={() => setAddOpen(true)} className="btn-primary">
              <Plus size={15} aria-hidden="true" /> {t('dues.addManual')}
            </button>
            <button onClick={refreshAll} className="btn-icon" aria-label={t('common.refresh')}>
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
          </>
        }
      />

      {offline && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200/70 flex items-center gap-2 text-xs text-amber-900 font-medium">
          <WifiOff size={14} className="shrink-0 text-amber-600" />
          <span className="flex-1">{t('dash.offlineNotice')}</span>
          <button onClick={refreshAll} className="shrink-0 font-bold underline">
            {t('common.retry')}
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        <KpiCard
          icon={<Building2 size={13} aria-hidden="true" />}
          label={t('dues.kpiSupplierPayable')}
          value={formatMoney(summary.total_payable_open)}
          detail={`${summary.payable_open_count} ${t('dues.openAccounts')}`}
        />
        <KpiCard
          icon={<User size={13} aria-hidden="true" />}
          label={t('dues.kpiCustomerReceivable')}
          value={formatMoney(summary.total_receivable_open)}
          detail={`${summary.receivable_open_count} ${t('dues.openAccounts')}`}
        />
        <KpiCard
          icon={<AlertTriangle size={13} aria-hidden="true" />}
          label={t('dues.kpiOverdue')}
          value={formatMoney(summary.overdue_amount)}
          detail={`${summary.overdue_count} ${t('dues.overdueItems')}`}
          tone={summary.overdue_count > 0 ? 'danger' : undefined}
        />
        <KpiCard
          icon={<CheckCircle2 size={13} aria-hidden="true" />}
          label={t('dues.kpiSettledMonth')}
          value={formatMoney(summary.paid_this_month)}
          detail={`${receipts.length} ${t('dues.receiptsArchived')}`}
        />
      </div>

      <div className="space-y-3">
        <div className="flex gap-1.5 overflow-x-auto scrollbar-none -mx-4 px-4 sm:mx-0 sm:px-0" role="tablist">
          <TabChip active={tab === 'payable'} onClick={() => setTab('payable')}>
            <Building2 size={14} aria-hidden="true" /> {t('dues.payables')}
            <span className="tabular-nums opacity-60">{summary.payable_open_count}</span>
          </TabChip>
          <TabChip active={tab === 'receivable'} onClick={() => setTab('receivable')}>
            <User size={14} aria-hidden="true" /> {t('dues.receivables')}
            <span className="tabular-nums opacity-60">{summary.receivable_open_count}</span>
          </TabChip>
          <TabChip active={tab === 'receipts'} onClick={() => setTab('receipts')}>
            <ReceiptText size={14} aria-hidden="true" /> {t('dues.scannedReceipts')}
            <span className="tabular-nums opacity-60">{receipts.length}</span>
          </TabChip>
        </div>

        {listTab && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <div className="relative flex-1 sm:max-w-xs">
              <Search
                size={14}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('dues.searchPlaceholder')}
                aria-label={t('dues.searchPlaceholder')}
                className="pill-search"
              />
            </div>
            <div className="flex gap-1.5 overflow-x-auto scrollbar-none" role="group" aria-label={t('dues.showFilter')}>
              {STATUS_FILTERS.map((filter) => (
                <button
                  key={filter.value}
                  type="button"
                  onClick={() => setStatusFilter(filter.value)}
                  aria-pressed={statusFilter === filter.value}
                  className={statusFilter === filter.value ? 'chip-on' : 'chip-off'}
                >
                  {t(filter.label)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {tab === 'receipts' ? (
        receiptsLoading ? (
          <SkeletonList rows={4} />
        ) : receiptsError ? (
          <LoadError message={receiptsError} onRetry={loadReceipts} t={t} />
        ) : receipts.length === 0 ? (
          <EmptyState
            icon={ReceiptText}
            title={t('dues.noReceiptsTitle')}
            body={t('dues.noReceiptsBody')}
            action={
              <button onClick={() => setScannerOpen(true)} className="btn-primary">
                <Camera size={15} aria-hidden="true" /> {t('dues.snapReceipt')}
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {receipts.map((r) => (
              <ReceiptCard key={r.id} receipt={r} t={t} />
            ))}
          </div>
        )
      ) : loading && dues.length === 0 ? (
        <SkeletonList rows={5} />
      ) : loadError ? (
        <LoadError message={loadError} onRetry={loadDues} t={t} />
      ) : dues.length === 0 ? (
        <EmptyState
          icon={CreditCard}
          title={t('dues.emptyTitle')}
          body={t('dues.emptyBody')}
          action={
            <button onClick={() => setScannerOpen(true)} className="btn-primary">
              <Camera size={15} aria-hidden="true" /> {t('dues.snapReceipt')}
            </button>
          }
        />
      ) : (
        <div className="space-y-2.5">
          {dues.map((d) => (
            <DueCard
              key={d.id}
              due={d}
              t={t}
              expanded={expandedId === d.id}
              payments={paymentsByDue[d.id]}
              historyState={historyState[d.id]}
              onToggleHistory={() => toggleHistory(d.id)}
              onRetryHistory={() => loadHistory(d.id)}
              onPay={() => setPayingDue(d)}
              onCreatePayLink={
                !offline && d.due_type === 'receivable' && Number(d.balance_due) > 0
                  ? async () => {
                      if (linkBusyId) return;
                      setLinkBusyId(d.id);
                      try {
                        const res = await api.post<{
                          ok: boolean;
                          url: string;
                          whatsapp_url: string | null;
                          transaction: { gateway_id: string };
                        }>('/payments/payment-link', { due_id: d.id }, { timeout: 15_000, noRetry: true });
                        setPayLinkModal({
                          due: d,
                          url: res.url,
                          whatsappUrl: res.whatsapp_url,
                          gatewayId: res.transaction.gateway_id,
                        });
                      } catch (err: any) {
                        toast.error(err?.message || t('mercy.loadFailed'));
                      } finally {
                        setLinkBusyId(null);
                      }
                    }
                  : undefined
              }
              payLinkBusy={linkBusyId === d.id}
              onDelete={() => handleDeleteDue(d)}
            />
          ))}
        </div>
      )}

      {payLinkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
          <div className="card max-w-md w-full max-h-[92dvh] overflow-y-auto p-5 space-y-4 text-center">
            <div className="flex items-center justify-between gap-2">
              <div className="text-left min-w-0">
                <h3 className="font-display font-bold text-base text-ink-900 truncate">
                  {t('mercy.duePayLinkTitle')}
                </h3>
                <p className="text-xs text-stone-500 truncate">
                  {payLinkModal.due.party_name} · {formatMoney(Number(payLinkModal.due.balance_due))}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPayLinkModal(null)}
                aria-label={t('common.close')}
                className="w-8 h-8 rounded-full bg-stone-100 hover:bg-stone-200 flex items-center justify-center shrink-0"
              >
                <X size={15} />
              </button>
            </div>

            <div className="p-2.5 bg-white rounded-2xl border-2 border-stone-200 inline-flex items-center justify-center">
              <QRCodeSVG value={payLinkModal.url} size={184} level="M" includeMargin />
            </div>

            <p className="text-xs text-stone-600 leading-relaxed">{t('mercy.duePayLinkHint')}</p>

            <div className="flex items-center gap-2 rounded-xl bg-stone-50 border border-stone-200 px-3 py-2 text-left">
              <span className="font-mono text-[11px] text-ink-900 truncate flex-1">{payLinkModal.url}</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard
                    ?.writeText(payLinkModal.url)
                    .then(() => toast.success(t('agent.copied')))
                    .catch(() => {});
                }}
                className="btn-secondary text-[11px] !py-1 !px-2.5 rounded-lg shrink-0"
              >
                <Copy size={11} />
                <span>{t('agent.copy')}</span>
              </button>
            </div>

            <div className="flex flex-wrap justify-center gap-2">
              {payLinkModal.whatsappUrl && (
                <a
                  href={payLinkModal.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-primary text-xs !py-2 !px-3.5"
                >
                  <ExternalLink size={13} />
                  <span>{t('mercy.sendWhatsApp')}</span>
                </a>
              )}
              <button
                type="button"
                disabled={checkingPayLink}
                onClick={async () => {
                  setCheckingPayLink(true);
                  try {
                    const st = await api.get<{ status: string; reconciled?: { due_settled?: boolean } }>(
                      `/payments/transactions/${encodeURIComponent(payLinkModal.gatewayId)}/status`,
                      { timeout: 10_000, noRetry: true }
                    );
                    if (st.status === 'succeeded') {
                      toast.success(t('mercy.duePaidVerified'));
                      setPayLinkModal(null);
                      loadDues();
                    } else {
                      toast.info(t('mercy.dueStillPending'));
                    }
                  } catch (err: any) {
                    toast.error(err?.message || t('mercy.loadFailed'));
                  } finally {
                    setCheckingPayLink(false);
                  }
                }}
                className="btn-secondary text-xs !py-2 !px-3.5 rounded-full"
              >
                {checkingPayLink ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                <span>{t('mercy.checkNow')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {payingDue && (
        <PaymentDialog
          due={payingDue}
          t={t}
          onClose={() => setPayingDue(null)}
          onRecorded={(dueId) => {
            setPayingDue(null);
            toast.success(t('dues.paymentRecorded'));
            // The open history is refetched so the new payment shows at once.
            setPaymentsByDue((prev) => {
              const next = { ...prev };
              delete next[dueId];
              return next;
            });
            if (expandedId === dueId) loadHistory(dueId);
            loadDues();
          }}
        />
      )}

      {addOpen && (
        <AddDueDialog
          t={t}
          initialType={tab === 'receivable' ? 'receivable' : 'payable'}
          onClose={() => setAddOpen(false)}
          onCreated={() => {
            setAddOpen(false);
            toast.success(t('dues.createdSuccess'));
            loadDues();
          }}
        />
      )}

      {scannerOpen && (
        <ReceiptScanner
          onClose={() => setScannerOpen(false)}
          onCommitted={() => {
            loadDues();
            loadReceipts();
          }}
        />
      )}
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
  detail,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  detail: string;
  tone?: 'danger';
}) {
  return (
    <div className="card p-4 space-y-1 min-w-0">
      <div className={`meta-label flex items-start gap-1.5 ${tone === 'danger' ? 'text-danger' : ''}`}>
        <span className="shrink-0 mt-px">{icon}</span>
        <span className="line-clamp-2">{label}</span>
      </div>
      {/* An amount is never cut short ("3,450,00…" reads as another number):
          on a narrow phone the currency wraps onto its own line instead. */}
      <div className={`stat-value break-words max-xs:text-lg ${tone === 'danger' ? '!text-danger' : ''}`}>{value}</div>
      <div className="text-[11px] text-stone-400 tabular-nums truncate">{detail}</div>
    </div>
  );
}

function TabChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick} className={`${active ? 'chip-on' : 'chip-off'} shrink-0`}>
      {children}
    </button>
  );
}

function LoadError({ message, onRetry, t }: { message: string; onRetry: () => void; t: Translate }) {
  return (
    <div className="card p-8 text-center" role="alert">
      <AlertTriangle size={22} className="mx-auto text-danger mb-2" aria-hidden="true" />
      <p className="text-sm font-semibold text-ink-900 mb-3">{message}</p>
      <button type="button" onClick={onRetry} className="btn-secondary">
        <RefreshCw size={14} aria-hidden="true" /> {t('common.retry')}
      </button>
    </div>
  );
}

function ReceiptCard({ receipt: r, t }: { receipt: ScannedReceiptRow; t: Translate }) {
  const applied = r.applied_summary || {};
  const vendor = r.vendor_name || t('dues.unknownSupplier');
  return (
    <div className="card p-4 flex gap-3.5 items-start">
      {r.image_thumbnail ? (
        <img
          src={r.image_thumbnail}
          alt=""
          className="w-16 h-20 rounded-xl object-cover border border-stone-200 shrink-0"
        />
      ) : (
        <div className="w-16 h-20 rounded-xl bg-stone-100 flex items-center justify-center text-stone-400 shrink-0">
          <ReceiptText size={22} aria-hidden="true" />
        </div>
      )}
      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="font-bold text-sm text-ink-900 truncate">{vendor}</div>
            <div className="text-[11px] text-stone-400 tabular-nums">
              {r.receipt_number ? `#${r.receipt_number} · ` : ''}
              {formatDate(r.receipt_date || r.created_at)}
            </div>
          </div>
          <div className="text-right shrink-0 space-y-1">
            <div className="font-display font-bold text-sm tabular-nums text-ink-900">
              {formatMoney(Number(r.total_amount) || 0)}
            </div>
            {receiptStatusBadge(r.payment_status, t)}
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {Number(applied.total_units_added) > 0 && (
            <span className="badge-neutral text-[10px] tabular-nums">
              <Boxes size={10} aria-hidden="true" /> {t('dues.unitsAdded', { count: Number(applied.total_units_added) })}
            </span>
          )}
          {Number(applied.expenses_total) > 0 && (
            <span className="badge-neutral text-[10px] tabular-nums">
              <Wallet size={10} aria-hidden="true" /> {t('dues.expensesTag', { amount: formatMoney(Number(applied.expenses_total)) })}
            </span>
          )}
          {Number(r.balance_due) > 0 && (
            <span className="badge-warning text-[10px] tabular-nums">
              <CreditCard size={10} aria-hidden="true" /> {t('dues.remainingTag', { amount: formatMoney(Number(r.balance_due)) })}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function DueCard({
  due: d,
  t,
  expanded,
  payments,
  historyState,
  onToggleHistory,
  onRetryHistory,
  onPay,
  onCreatePayLink,
  payLinkBusy,
  onDelete,
}: {
  due: DueRow;
  t: Translate;
  expanded: boolean;
  payments: DuePayment[] | undefined;
  historyState: 'loading' | 'failed' | undefined;
  onToggleHistory: () => void;
  onRetryHistory: () => void;
  onPay: () => void;
  onCreatePayLink?: () => void;
  payLinkBusy?: boolean;
  onDelete: () => void;
}) {
  const total = Number(d.total_amount) || 0;
  const paid = Number(d.amount_paid) || 0;
  const balance = Number(d.balance_due) || 0;
  const pct = total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0;
  const overdue = isOverdue(d);
  const note = noteText(d.note, t);
  const historyId = `due-history-${d.id}`;

  return (
    <div className="card p-4 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 sm:gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-display font-bold text-sm sm:text-base text-ink-900 break-words">{d.party_name}</span>
            {d.status === 'paid' ? (
              <span className="badge-success">{t('dues.statusPaid')}</span>
            ) : overdue ? (
              <span className="badge-danger">
                <AlertTriangle size={10} aria-hidden="true" /> {t('dues.statusOverdue')}
              </span>
            ) : d.status === 'partial' ? (
              <span className="badge-warning">{t('dues.statusPartial')}</span>
            ) : (
              <span className="badge-neutral">{t('dues.statusUnpaid')}</span>
            )}
            {d.reference && <span className="text-[11px] font-mono text-stone-400">#{d.reference}</span>}
          </div>
          <div className="text-xs text-stone-500 flex flex-wrap items-center gap-x-3 gap-y-0.5">
            {d.party_phone && <span className="tabular-nums">{d.party_phone}</span>}
            {d.due_date && (
              <span className={`inline-flex items-center gap-1 ${overdue ? 'text-danger font-semibold' : ''}`}>
                <Clock size={11} aria-hidden="true" /> {t('dues.dueOn', { date: formatDate(d.due_date) })}
              </span>
            )}
            {note && <span className="truncate max-w-xs text-stone-400">{note}</span>}
          </div>
        </div>

        {/* On a phone the amounts take their own line instead of squeezing the name. */}
        <div className="shrink-0 flex items-end justify-between gap-3 sm:block sm:text-right">
          <div>
            <div className="text-[11px] text-stone-400">{t('dues.balanceRemaining')}</div>
            <div className={`font-display font-extrabold text-lg tabular-nums ${balance > 0 ? 'text-ink-900' : 'text-success'}`}>
              {formatMoney(balance)}
            </div>
          </div>
          <div className="text-[11px] text-stone-400 tabular-nums text-right pb-1 sm:pb-0">
            {t('dues.paidOfTotal', { paid: formatMoney(paid), total: formatMoney(total) })}
          </div>
        </div>
      </div>

      <div
        className="h-1.5 rounded-full bg-stone-100 overflow-hidden"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-label={t('dues.paidOfTotal', { paid: formatMoney(paid), total: formatMoney(total) })}
      >
        <div
          className={`h-full rounded-full transition-all ${d.status === 'paid' ? 'bg-success' : overdue ? 'bg-danger' : 'bg-ink-900'}`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <button
          type="button"
          onClick={onToggleHistory}
          aria-expanded={expanded}
          aria-controls={historyId}
          className="text-xs font-semibold text-stone-500 hover:text-ink-900 inline-flex items-center gap-1 min-h-[36px]"
        >
          {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          {t('dues.paymentHistory', { count: Number(d.payment_count) || 0 })}
        </button>

        <div className="flex items-center gap-2">
          {onCreatePayLink && (
            <button
              type="button"
              onClick={onCreatePayLink}
              disabled={payLinkBusy}
              className="btn-secondary !min-h-[36px] !px-3 rounded-full text-xs"
            >
              {payLinkBusy ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} aria-hidden="true" />}
              <span>{t('mercy.duePayLink')}</span>
            </button>
          )}
          {balance > 0 && (
            <button type="button" onClick={onPay} className="btn-primary !min-h-[36px] !px-3.5">
              <Wallet size={13} aria-hidden="true" /> {t('dues.recordPayment')}
            </button>
          )}
          <button
            type="button"
            onClick={onDelete}
            className="w-9 h-9 rounded-xl text-stone-400 hover:text-danger hover:bg-danger-soft flex items-center justify-center"
            aria-label={t('dues.removeNamed', { party: d.party_name })}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      {expanded && (
        <div id={historyId} className="inset-well space-y-2 animate-fade-in">
          {historyState === 'loading' && !payments ? (
            <div className="flex justify-center py-2 text-stone-400">
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
            </div>
          ) : historyState === 'failed' ? (
            <div className="flex items-center justify-between gap-2 text-xs text-danger" role="alert">
              <span>{t('dues.historyFailed')}</span>
              <button type="button" onClick={onRetryHistory} className="font-bold underline">
                {t('common.retry')}
              </button>
            </div>
          ) : !payments || payments.length === 0 ? (
            <div className="text-xs text-stone-400 text-center py-2">{t('dues.noPaymentsYet')}</div>
          ) : (
            <ul className="divide-y divide-stone-200/60 text-xs">
              {payments.map((pm) => {
                const paymentNote = noteText(pm.note, t);
                return (
                  <li key={pm.id} className="py-2 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-bold tabular-nums text-ink-900">+{formatMoney(Number(pm.amount))}</span>
                      <span className="text-stone-500 ml-2">{paymentLabel(pm.payment_method, t)}</span>
                      {pm.reference && <span className="text-stone-400 ml-2 font-mono">#{pm.reference}</span>}
                      {paymentNote && <div className="text-stone-500 mt-0.5 break-words">{paymentNote}</div>}
                    </div>
                    <div className="text-right shrink-0 text-[11px] text-stone-400">
                      <div className="tabular-nums">{formatDate(pm.paid_at)}</div>
                      {pm.recorded_by_name && <div>{t('dues.recordedBy', { name: pm.recorded_by_name })}</div>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** Closes on Escape, like every dialog in the app. */
function useEscape(onClose: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, enabled]);
}

function parseAmount(value: string): number {
  const n = Number(value.replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
}

function PaymentDialog({
  due,
  t,
  onClose,
  onRecorded,
}: {
  due: DueRow;
  t: Translate;
  onClose: () => void;
  onRecorded: (dueId: number) => void;
}) {
  const balance = Number(due.balance_due) || 0;
  const [amount, setAmount] = useState(String(balance));
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  useEscape(onClose, !submitting);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const value = parseAmount(amount);
    if (!(value > 0)) {
      setError(t('dues.paymentInvalid'));
      return;
    }
    if (value > balance + 0.005) {
      setError(t('dues.paymentOverBalance', { amount: formatMoney(balance) }));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const payload = {
        amount: value,
        payment_method: method,
        reference: reference.trim() || null,
        note: note.trim() || null,
      };
      if (due.id < 0) {
        await recordOfflineDuePayment(due.id, payload);
      } else {
        try {
          await api.post(`/dues/${due.id}/payments`, payload, { timeout: 5000 });
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          await recordOfflineDuePayment(due.id, payload);
        }
      }
      onRecorded(due.id);
    } catch (err: any) {
      setError(err?.message || t('dues.paymentFailed'));
      setSubmitting(false);
    }
  }

  return (
    <div className="sheet-backdrop" onClick={() => !submitting && onClose()}>
      <form
        onSubmit={submit}
        className="sheet p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="due-payment-title"
        noValidate
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="due-payment-title" className="section-title">
              {t('dues.recordPayment')}
            </h2>
            <p className="text-xs text-stone-400 truncate">
              {due.party_name} · {t('dues.balanceRemaining')}: {formatMoney(balance)}
            </p>
          </div>
          <button type="button" onClick={onClose} className="btn-icon" aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>

        <div>
          <label className="label" htmlFor="due-payment-amount">
            {t('dues.paymentAmount')}
          </label>
          <input
            id="due-payment-amount"
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="input font-display font-bold text-lg tabular-nums"
            autoFocus
          />
          <div className="flex flex-wrap gap-1.5 mt-2">
            {[0.25, 0.5, 1].map((fraction) => {
              const value = fraction === 1 ? balance : Math.round(balance * fraction);
              return (
                <button
                  key={fraction}
                  type="button"
                  onClick={() => setAmount(String(value))}
                  className="chip-off !min-h-[30px] !px-2.5 !text-[11px]"
                >
                  {fraction === 1 ? t('dues.full') : `${fraction * 100}%`} · {formatMoney(value)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="label" htmlFor="due-payment-method">
              {t('pos.paymentMethod')}
            </label>
            <select
              id="due-payment-method"
              value={method}
              onChange={(e) => setMethod(e.target.value as PaymentMethod)}
              className="input"
            >
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {paymentLabel(m, t)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="due-payment-reference">
              {t('dues.reference')}
            </label>
            <input
              id="due-payment-reference"
              type="text"
              value={reference}
              maxLength={80}
              onChange={(e) => setReference(e.target.value)}
              placeholder={t('common.optional')}
              className="input"
            />
          </div>
        </div>

        <div>
          <label className="label" htmlFor="due-payment-note">
            {t('dues.note')}
          </label>
          <input
            id="due-payment-note"
            type="text"
            value={note}
            maxLength={240}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('common.optional')}
            className="input"
          />
        </div>

        {error && (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        )}

        <button type="submit" disabled={submitting} className="btn-primary w-full !min-h-[48px]">
          {submitting ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <CheckCircle2 size={16} aria-hidden="true" />}
          {t('dues.confirmPayment')}
        </button>
      </form>
    </div>
  );
}

function AddDueDialog({
  t,
  initialType,
  onClose,
  onCreated,
}: {
  t: Translate;
  initialType: 'payable' | 'receivable';
  onClose: () => void;
  onCreated: () => void;
}) {
  const [type, setType] = useState<'payable' | 'receivable'>(initialType);
  const [party, setParty] = useState('');
  const [phone, setPhone] = useState('');
  const [reference, setReference] = useState('');
  const [total, setTotal] = useState('');
  const [paid, setPaid] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  useEscape(onClose, !submitting);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const totalValue = parseAmount(total);
    const paidValue = paid.trim() ? parseAmount(paid) : 0;
    if (!party.trim()) {
      setError(t('dues.nameRequired'));
      return;
    }
    if (!(totalValue > 0)) {
      setError(t('dues.totalRequired'));
      return;
    }
    if (!(paidValue >= 0)) {
      setError(t('dues.paymentInvalid'));
      return;
    }
    if (paidValue > totalValue) {
      setError(t('dues.paidOverTotal'));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const payload = {
        due_type: type,
        party_name: party.trim(),
        party_phone: phone.trim() || null,
        reference: reference.trim() || null,
        total_amount: totalValue,
        amount_paid: paidValue,
        due_date: dueDate || null,
        note: note.trim() || null,
      };
      try {
        await api.post('/dues', payload, { timeout: 5000 });
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        await saveOfflineDue(payload);
      }
      onCreated();
    } catch (err: any) {
      setError(err?.message || t('dues.createFailed'));
      setSubmitting(false);
    }
  }

  return (
    <div className="sheet-backdrop" onClick={() => !submitting && onClose()}>
      <form
        onSubmit={submit}
        className="sheet p-5 space-y-3.5"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-due-title"
        noValidate
      >
        <div className="flex items-center justify-between">
          <h2 id="add-due-title" className="section-title">
            {t('dues.addManual')}
          </h2>
          <button type="button" onClick={onClose} className="btn-icon" aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-stone-100" role="radiogroup" aria-label={t('dues.typeLabel')}>
          {(['payable', 'receivable'] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={type === value}
              onClick={() => setType(value)}
              className={`min-h-[40px] rounded-xl text-xs font-semibold transition ${
                type === value ? 'bg-white text-ink-900 shadow-xs' : 'text-stone-500 hover:text-ink-900'
              }`}
            >
              {value === 'payable' ? t('dues.payables') : t('dues.receivables')}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="col-span-2">
            <label className="label" htmlFor="add-due-party">
              {type === 'payable' ? t('receiptScan.vendorName') : t('receiptScan.customerName')}
            </label>
            <input
              id="add-due-party"
              type="text"
              value={party}
              maxLength={120}
              onChange={(e) => setParty(e.target.value)}
              className="input"
              autoFocus
            />
          </div>
          <div>
            <label className="label" htmlFor="add-due-total">
              {t('receiptScan.totalBilled')}
            </label>
            <input
              id="add-due-total"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={total}
              onChange={(e) => setTotal(e.target.value)}
              className="input tabular-nums font-bold"
            />
          </div>
          <div>
            <label className="label" htmlFor="add-due-paid">
              {t('receiptScan.amountPaidNow')}
            </label>
            <input
              id="add-due-paid"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={paid}
              onChange={(e) => setPaid(e.target.value)}
              placeholder="0"
              className="input tabular-nums"
            />
          </div>
          <div>
            <label className="label" htmlFor="add-due-phone">
              {t('customers.phone')}
            </label>
            <input
              id="add-due-phone"
              type="tel"
              value={phone}
              maxLength={40}
              onChange={(e) => setPhone(e.target.value)}
              className="input"
            />
          </div>
          <div>
            <label className="label" htmlFor="add-due-date">
              {t('receiptScan.dueDateOptional')}
            </label>
            <input id="add-due-date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="input" />
          </div>
          <div>
            <label className="label" htmlFor="add-due-reference">
              {t('dues.reference')}
            </label>
            <input
              id="add-due-reference"
              type="text"
              value={reference}
              maxLength={80}
              onChange={(e) => setReference(e.target.value)}
              placeholder={t('dues.referencePlaceholder')}
              className="input"
            />
          </div>
          <div>
            <label className="label" htmlFor="add-due-note">
              {t('dues.note')}
            </label>
            <input
              id="add-due-note"
              type="text"
              value={note}
              maxLength={300}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('common.optional')}
              className="input"
            />
          </div>
        </div>

        {error && (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        )}

        <button type="submit" disabled={submitting} className="btn-primary w-full !min-h-[46px]">
          {submitting ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
          {t('common.save')}
        </button>
      </form>
    </div>
  );
}
