import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Search,
  X,
  ReceiptText,
  ChevronRight,
  Filter,
  ChevronLeft,
  AlertTriangle,
  Pencil,
  FileText,
  Plus,
  CheckCircle2,
  Trash2,
  Loader2,
  WifiOff,
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../../lib/api';
import { db } from '../../db/dexie';
import { useAuth } from '../../lib/auth';
import { getCachedStaffList } from '../../lib/offlineAuth';
import {
  getOfflineSalesList,
  getOfflineSaleDetail,
  getOfflineProformas,
  getOfflineProformaDetail,
  cacheOnlineProformas,
  deleteOfflineProforma,
  convertOfflineProformaToSale,
} from '../../lib/offlineData';
import type { PaymentMethod } from '../../db/dexie';
import { formatMoney, formatDateTime, formatTime, formatDate, paymentLabel, localIsoDate, daysAgoLocalIso } from '../../lib/format';
import { ReceiptModal } from '../../components/Receipt';
import { ReceiptEditorModal } from '../../components/ReceiptEditorModal';
import { SkeletonList } from '../../components/ui/Skeleton';
import { BlockingSpinner } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import type { ReceiptData } from '../../lib/receipt';
import { useT } from '../../lib/i18n';
import { useLiveRefresh } from '../../lib/liveSync';

interface SaleRow {
  id: number;
  local_id?: string;
  receipt_number: string | null;
  subtotal: string;
  discount: string;
  total: string;
  payment_method: string;
  amount_paid: string;
  payment_reference?: string | null;
  status: string;
  created_at: string;
  synced_at: string;
  updated_at?: string | null;
  edit_reason?: string | null;
  edited_by_name?: string | null;
  seller_name: string;
  customer_name?: string | null;
  customer_phone?: string | null;
  item_count: string;
  /** Discount above the seller's limit, recorded as given and flagged for review. */
  discount_over_limit?: boolean;
}

interface SaleDetail extends SaleRow {
  seller_id: number;
  items: {
    id?: number;
    product_id?: number | null;
    product_name: string;
    category_name?: string | null;
    quantity: string;
    unit_price: string;
    cost_price?: string;
    subtotal: string;
  }[];
}

interface ProformaRow {
  id: number;
  proforma_number: string;
  customer_name?: string | null;
  customer_phone?: string | null;
  subtotal: string;
  discount: string;
  total: string;
  valid_until?: string | null;
  note?: string | null;
  status: 'open' | 'converted' | 'cancelled';
  converted_sale_id?: number | null;
  created_at: string;
  updated_at?: string | null;
  seller_name: string;
  edited_by_name?: string | null;
  item_count: string;
}

interface ProformaDetail extends ProformaRow {
  items: {
    id?: number;
    product_id?: number | null;
    product_name: string;
    category_name?: string | null;
    quantity: string;
    unit_price: string;
    subtotal: string;
  }[];
}

interface Staff {
  id: number;
  name: string;
}

const PAGE_SIZE = 25;
const PAYMENT_METHODS = ['cash', 'momo', 'om', 'card', 'credit', 'other'] as const;
/** Typing pauses this long before the list is searched again. */
const SEARCH_DELAY_MS = 300;

function todayISO() {
  return localIsoDate();
}
function daysAgoISO(days: number) {
  return daysAgoLocalIso(days);
}

export default function SalesHistory() {
  const t = useT();
  const toast = useToast();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [offline, setOffline] = useState(false);
  const [activeTab, setActiveTab] = useState<'receipts' | 'proformas'>(
    params.get('tab') === 'proformas' ? 'proformas' : 'receipts'
  );
  const [sales, setSales] = useState<SaleRow[]>([]);
  const [total, setTotal] = useState(0);
  const [revenue, setRevenue] = useState(0);
  const [offset, setOffset] = useState(0);
  const [range, setRange] = useState<'today' | '7d' | '30d' | 'all'>('7d');

  // Saved Proformas state
  const [proformas, setProformas] = useState<ProformaRow[]>([]);
  const [proformaTotal, setProformaTotal] = useState(0);
  const [proformaAmount, setProformaAmount] = useState(0);
  const [proformaStatus, setProformaStatus] = useState<'all' | 'open' | 'converted'>('all');
  const [proformaQuery, setProformaQuery] = useState('');
  const [proformaLoading, setProformaLoading] = useState(false);
  const [proformaDetail, setProformaDetail] = useState<ProformaDetail | null>(null);
  const [creatingProforma, setCreatingProforma] = useState(false);

  const ranges = [
    { key: 'today', label: t('sales.today'), from: () => todayISO() },
    { key: '7d', label: t('sales.last7'), from: () => daysAgoISO(6) },
    { key: '30d', label: t('sales.last30'), from: () => daysAgoISO(29) },
    { key: 'all', label: t('sales.allTime'), from: () => '' },
  ] as const;

  const [sellerId, setSellerId] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('');
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [query, setQuery] = useState('');
  // The list follows the search after typing pauses, not on every keystroke.
  const [searchTerm, setSearchTerm] = useState('');
  const [staff, setStaff] = useState<Staff[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SaleDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const requestSeq = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(query.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    const seq = ++requestSeq.current;
    if (opts?.quiet !== true) setLoading(true);
    setError(null);
    try {
      const from = ranges.find((r) => r.key === range)!.from();
      const search = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
      if (from) {
        search.set('from', from);
        search.set('to', todayISO());
      }
      if (sellerId) search.set('seller_id', sellerId);
      if (paymentMethod) search.set('payment_method', paymentMethod);
      if (searchTerm) search.set('q', searchTerm);
      if (flaggedOnly) search.set('flagged', 'discount');

      const res = await api.get<{ sales: SaleRow[]; total: number; revenue: number }>(
        `/reports/sales/list?${search}`,
        { timeout: 5000 }
      );
      // A slower, older search must not replace the results of a newer one.
      if (seq !== requestSeq.current) return;
      setSales(Array.isArray(res?.sales) ? res.sales : []);
      setTotal(Number(res?.total) || 0);
      setRevenue(Number(res?.revenue) || 0);
      setOffline(false);
    } catch (err: any) {
      if (seq !== requestSeq.current) return;
      if (shouldFallBackOffline(err)) {
        try {
          const from = ranges.find((r) => r.key === range)!.from();
          const localRes = await getOfflineSalesList({
            from: from || undefined,
            to: from ? todayISO() : undefined,
            sellerId: sellerId || undefined,
            paymentMethod: paymentMethod || undefined,
            q: searchTerm || undefined,
            limit: PAGE_SIZE,
            offset,
          });
          if (seq !== requestSeq.current) return;
          setSales(localRes.sales as any);
          setTotal(localRes.total);
          setRevenue(localRes.revenue);
          setOffline(true);
          return;
        } catch {}
      }
      setError(err?.message || t('sales.loadFailed'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
    // `ranges` is rebuilt every render; `range` is the value that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, offset, sellerId, paymentMethod, searchTerm, flaggedOnly, t]);

  useEffect(() => {
    load();
  }, [load]);

  const loadProformas = useCallback(async () => {
    setProformaLoading(true);
    try {
      const sp = new URLSearchParams({ limit: '50', offset: '0' });
      if (proformaStatus !== 'all') sp.set('status', proformaStatus);
      if (proformaQuery.trim()) sp.set('q', proformaQuery.trim());
      const res = await api.get<{ proformas: ProformaRow[]; total: number; total_amount: number }>(
        `/proformas?${sp}`,
        { timeout: 5000 }
      );
      const list = Array.isArray(res?.proformas) ? res.proformas : [];
      if (proformaStatus === 'all' && !proformaQuery.trim()) {
        await cacheOnlineProformas(list).catch(() => {});
      }
      setProformas(list);
      setProformaTotal(Number(res?.total) || 0);
      setProformaAmount(Number(res?.total_amount) || 0);
      setOffline(false);
    } catch (err) {
      if (shouldFallBackOffline(err)) {
        try {
          const local = await getOfflineProformas({ status: proformaStatus, q: proformaQuery });
          setProformas(local.proformas as any);
          setProformaTotal(local.total);
          setProformaAmount(local.total_amount);
          setOffline(true);
          return;
        } catch {}
      }
      setProformas([]);
    } finally {
      setProformaLoading(false);
    }
  }, [proformaStatus, proformaQuery]);

  useEffect(() => {
    if (activeTab === 'proformas') {
      void loadProformas();
    }
  }, [activeTab, loadProformas]);

  useLiveRefresh(['sales', 'proformas'], () => {
    if (activeTab === 'proformas') void loadProformas();
    else void load({ quiet: true });
  });

  const openProforma = useCallback(
    async (id: number) => {
      setLoadingDetail(true);
      try {
        if (id < 0) {
          const local = await getOfflineProformaDetail(id);
          if (local) setProformaDetail(local as any);
          return;
        }
        try {
          const remote = await api.get<ProformaDetail>(`/proformas/${id}`, { timeout: 5000 });
          await cacheOnlineProformas([remote]).catch(() => {});
          setProformaDetail(remote);
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          const local = await getOfflineProformaDetail(id);
          if (local) setProformaDetail(local as any);
          else throw err;
        }
      } catch (err: any) {
        toast.error(err?.message || t('sales.openFailed'));
      } finally {
        setLoadingDetail(false);
      }
    },
    [t, toast]
  );

  useEffect(() => {
    api
      .get<Staff[]>('/auth/sellers', { timeout: 4000 })
      .then((s) => setStaff(Array.isArray(s) ? s : []))
      .catch(() => setStaff(getCachedStaffList().map((u) => ({ id: u.id, name: u.name }))));
  }, []);

  const openSale = useCallback(
    async (id: number, localId?: string) => {
      setLoadingDetail(true);
      try {
        if (id <= 0 && localId) {
          const local = await getOfflineSaleDetail(localId);
          if (local) setDetail(local as any);
          return;
        }
        try {
          setDetail(await api.get<SaleDetail>(`/reports/sales/${id}`, { timeout: 5000 }));
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          const local = await getOfflineSaleDetail(localId || id);
          if (local) setDetail(local as any);
          else throw err;
        }
      } catch (err: any) {
        setError(err?.message || t('sales.openFailed'));
      } finally {
        setLoadingDetail(false);
      }
    },
    [t]
  );

  useEffect(() => {
    const openId = params.get('open');
    if (openId) {
      // Only sales that reached the store computer have a numeric id to open.
      if (/^\d+$/.test(openId)) openSale(Number(openId));
      params.delete('open');
      setParams(params, { replace: true });
    }
    // Runs once: the link is consumed and removed from the address.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function resetFilters() {
    setRange('7d');
    setSellerId('');
    setPaymentMethod('');
    setFlaggedOnly(false);
    setQuery('');
    setSearchTerm('');
    setOffset(0);
  }

  const filtersActive =
    range !== '7d' || sellerId !== '' || paymentMethod !== '' || flaggedOnly || query.trim() !== '';
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-3 max-w-5xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display font-extrabold text-xl sm:text-2xl">
            {activeTab === 'receipts' ? t('sales.title') : t('proforma.title')}
          </h1>
          <p className="text-xs text-ink/40 mt-0.5">
            {activeTab === 'receipts'
              ? t('sales.count', { count: total, amount: formatMoney(revenue) })
              : t('sales.count', { count: proformaTotal, amount: formatMoney(proformaAmount) })}
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <div className="inline-flex items-center p-1 rounded-full bg-stone-100 dark:bg-stone-800 border border-stone-200/70 dark:border-stone-700/70">
            <button
              type="button"
              onClick={() => setActiveTab('receipts')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition ${
                activeTab === 'receipts'
                  ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
              }`}
            >
              {t('sales.tabReceipts')}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('proformas')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition ${
                activeTab === 'proformas'
                  ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
              }`}
            >
              {t('sales.tabProformas')}
            </button>
          </div>
          {activeTab === 'proformas' && (
            <button
              type="button"
              onClick={() => setCreatingProforma(true)}
              className="pill-action !py-2 !px-3.5 text-xs shrink-0"
            >
              <Plus size={14} /> {t('proforma.newButton')}
            </button>
          )}
        </div>
      </div>

      {offline && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200/70 flex items-center gap-2 text-xs text-amber-900 font-medium">
          <WifiOff size={14} className="shrink-0 text-amber-600" />
          <span className="flex-1">{t('dash.offlineNotice')}</span>
          <button onClick={() => (activeTab === 'proformas' ? loadProformas() : load())} className="shrink-0 font-bold underline">
            {t('common.retry')}
          </button>
        </div>
      )}

      {activeTab === 'proformas' ? (
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-ink/30 pointer-events-none" size={16} />
            <input
              value={proformaQuery}
              onChange={(e) => setProformaQuery(e.target.value)}
              placeholder={t('proforma.searchPlaceholder')}
              aria-label={t('proforma.searchPlaceholder')}
              className="input pl-9 pr-9"
              type="search"
            />
            {proformaQuery && (
              <button
                onClick={() => setProformaQuery('')}
                className="absolute right-1 top-1/2 -translate-y-1/2 p-2.5 text-ink/40"
                aria-label={t('common.clearSearch')}
              >
                <X size={16} />
              </button>
            )}
          </div>

          <div className="flex gap-1.5 overflow-x-auto scrollbar-none pb-0.5">
            {(
              [
                ['all', t('proforma.allStatuses')],
                ['open', t('proforma.statusOpen')],
                ['converted', t('proforma.statusConverted')],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setProformaStatus(key)}
                className={proformaStatus === key ? 'chip-on' : 'chip-off'}
              >
                {label}
              </button>
            ))}
          </div>

          {proformaLoading ? (
            <SkeletonList rows={5} />
          ) : proformas.length === 0 ? (
            <div className="card p-10 text-center flex flex-col items-center gap-2">
              <FileText size={28} className="text-ink/20" />
              <div className="font-semibold text-sm">{t('proforma.emptyTitle')}</div>
              <p className="text-sm text-ink/50 max-w-xs">{t('proforma.emptyBody')}</p>
              <button type="button" onClick={() => setCreatingProforma(true)} className="btn-primary mt-2 text-xs">
                <Plus size={14} /> {t('proforma.newButton')}
              </button>
            </div>
          ) : (
            <div className="card divide-y divide-black/5">
              {proformas.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => openProforma(p.id)}
                  className="w-full flex items-center gap-3 px-3.5 py-3 text-left active:bg-black/[0.02]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-semibold text-sm truncate">{p.proforma_number}</span>
                      <span
                        className={
                          p.status === 'converted'
                            ? 'badge-success text-[10px]'
                            : p.status === 'cancelled'
                              ? 'badge-neutral text-[10px]'
                              : 'badge-info text-[10px]'
                        }
                      >
                        {p.status === 'converted'
                          ? t('proforma.statusConverted')
                          : p.status === 'cancelled'
                            ? t('proforma.statusCancelled')
                            : t('proforma.statusOpen')}
                      </span>
                      {p.updated_at && (
                        <span className="badge-neutral text-[10px]">{t('sales.editedBadge')}</span>
                      )}
                    </div>
                    <div className="text-xs text-ink/50 truncate">
                      {formatDateTime(p.created_at)} · {p.seller_name}
                      {p.customer_name ? ` · ${p.customer_name}` : ''}
                    </div>
                    <div className="text-xs text-ink/50 truncate">
                      {t(Number(p.item_count) === 1 ? 'pos.item' : 'pos.items', { count: p.item_count })}
                      {p.valid_until ? ` · ${t('proforma.validUntil')} ${formatDate(p.valid_until)}` : ''}
                    </div>
                  </div>
                  <div className="font-bold text-sm tabular-nums shrink-0">{formatMoney(p.total)}</div>
                  <ChevronRight size={16} className="text-ink/20 shrink-0" />
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
      <>

      {/* Filters */}
      <div className="space-y-2">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-ink/30 pointer-events-none" size={16} />
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOffset(0);
            }}
            placeholder={t('sales.searchPlaceholder')}
            aria-label={t('sales.searchPlaceholder')}
            className="input pl-9 pr-9"
            type="search"
          />
          {query && (
            <button
              onClick={() => {
                setQuery('');
                setOffset(0);
              }}
              className="absolute right-1 top-1/2 -translate-y-1/2 p-2.5 text-ink/40"
              aria-label={t('common.clearSearch')}
            >
              <X size={16} />
            </button>
          )}
        </div>

        <div className="flex gap-1.5 overflow-x-auto scrollbar-none -mx-1 px-1 pb-0.5">
          {ranges.map((r) => (
            <button
              key={r.key}
              onClick={() => {
                setRange(r.key);
                setOffset(0);
              }}
              className={range === r.key ? 'chip-on' : 'chip-off'}
            >
              {r.label}
            </button>
          ))}
          <span className="w-px bg-black/10 shrink-0 my-1.5" aria-hidden="true" />
          <button
            onClick={() => {
              setFlaggedOnly((v) => !v);
              setOffset(0);
            }}
            aria-pressed={flaggedOnly}
            className={flaggedOnly ? 'chip-on' : 'chip-off'}
          >
            <AlertTriangle size={13} aria-hidden="true" /> {t('sales.discountOverLimit')}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {staff.length > 0 && (
            <select
              className="input !py-2 text-sm"
              aria-label={t('sales.seller')}
              value={sellerId}
              onChange={(e) => {
                setSellerId(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">{t('sales.allSellers')}</option>
              {(staff || []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
          <select
            className="input !py-2 text-sm"
            aria-label={t('sales.payment')}
            value={paymentMethod}
            onChange={(e) => {
              setPaymentMethod(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">{t('sales.allPayments')}</option>
            {PAYMENT_METHODS.map((method) => (
              <option key={method} value={method}>
                {paymentLabel(method, t)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <SkeletonList rows={8} />
      ) : error ? (
        <div className="card p-8 text-center" role="alert">
          <div className="font-semibold mb-1">{t('sales.loadFailed')}</div>
          <p className="text-sm text-ink/50 mb-4">{error}</p>
          <button onClick={() => load()} className="btn-primary mx-auto">
            {t('common.retry')}
          </button>
        </div>
      ) : (sales || []).length === 0 ? (
        <div className="card p-10 text-center flex flex-col items-center gap-2">
          <ReceiptText size={28} className="text-ink/20" />
          <div className="font-semibold text-sm">{t('sales.emptyTitle')}</div>
          <p className="text-sm text-ink/50 max-w-xs">
            {filtersActive ? t('sales.emptyFiltered') : t('sales.emptyBody')}
          </p>
          {filtersActive && (
            <button onClick={resetFilters} className="btn-ghost mt-2">
              <Filter size={14} /> {t('common.clearFilters')}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="card divide-y divide-black/5">
            {(sales || []).map((s) => (
              <button
                key={s.local_id || s.id}
                onClick={() => openSale(s.id, s.local_id)}
                className="w-full flex items-center gap-3 px-3.5 py-3 text-left active:bg-black/[0.02]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-sm truncate">
                      {s.receipt_number || t('dash.saleNumber', { id: s.id })}
                    </span>
                    {s.updated_at && (
                      <span className="badge-info text-[10px] shrink-0">{t('sales.editedBadge')}</span>
                    )}
                  </div>
                  <div className="text-xs text-ink/50 truncate">
                    {formatDateTime(s.created_at)} · {s.seller_name}
                  </div>
                  <div className="text-xs text-ink/50 truncate">
                    {t(Number(s.item_count) === 1 ? 'pos.item' : 'pos.items', { count: s.item_count })} ·{' '}
                    {paymentLabel(s.payment_method, t)}
                    {Number(s.discount) > 0 && ` · −${formatMoney(s.discount)}`}
                  </div>
                  {s.discount_over_limit && (
                    <div className="mt-1 inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                      <AlertTriangle size={11} aria-hidden="true" />
                      {t('sales.discountOverLimit')}
                    </div>
                  )}
                </div>
                <div className="font-bold text-sm tabular-nums shrink-0">{formatMoney(s.total)}</div>
                <ChevronRight size={16} className="text-ink/20 shrink-0" />
              </button>
            ))}
          </div>

          {pageCount > 1 && (
            <div className="flex items-center justify-between gap-3 pt-1">
              <button
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                disabled={offset === 0}
                className="btn-ghost !py-2 !px-3 text-xs"
              >
                <ChevronLeft size={14} /> {t('common.previous')}
              </button>
              <span className="text-xs text-ink/50 tabular-nums">{t('sales.pageOf', { page, count: pageCount })}</span>
              <button
                onClick={() => setOffset(offset + PAGE_SIZE)}
                disabled={offset + PAGE_SIZE >= total}
                className="btn-ghost !py-2 !px-3 text-xs"
              >
                {t('common.next')} <ChevronRight size={14} />
              </button>
            </div>
          )}
        </>
      )}

      </>
      )}

      {loadingDetail && <BlockingSpinner />}

      {detail && (
        <SaleDetailModal
          sale={detail}
          onClose={() => setDetail(null)}
          onUpdated={(updated) => {
            setDetail(updated);
            void load();
          }}
        />
      )}

      {proformaDetail && (
        <ProformaDetailModal
          proforma={proformaDetail}
          actor={user ? { id: user.id, name: user.name } : undefined}
          onClose={() => setProformaDetail(null)}
          onUpdated={(updated) => {
            setProformaDetail(updated);
            void loadProformas();
          }}
          onConverted={() => {
            setProformaDetail(null);
            void loadProformas();
            void load();
          }}
          onDeleted={() => {
            setProformaDetail(null);
            void loadProformas();
          }}
        />
      )}

      {creatingProforma && (
        <ReceiptEditorModal
          mode="proforma"
          isNew
          initial={{ items: [{ product_name: '', quantity: 1, unit_price: 0 }] }}
          onClose={() => setCreatingProforma(false)}
          onSaved={(created) => {
            setCreatingProforma(false);
            setProformaDetail(created);
            void loadProformas();
          }}
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function SaleDetailModal({
  sale,
  onClose,
  onUpdated,
}: {
  sale: SaleDetail;
  onClose: () => void;
  onUpdated: (updated: SaleDetail) => void;
}) {
  const t = useT();
  const [showReceipt, setShowReceipt] = useState(false);
  const [editing, setEditing] = useState(false);

  const receipt: ReceiptData = {
    sale_id: sale.id,
    receipt_number: sale.receipt_number || `#${sale.id}`,
    created_at: sale.created_at,
    seller_name: sale.seller_name,
    customer_name: sale.customer_name || undefined,
    customer_phone: sale.customer_phone || undefined,
    items: (sale?.items || []).map((i) => ({
      product_name: i.product_name,
      quantity: Number(i.quantity),
      unit_price: Number(i.unit_price),
      subtotal: Number(i.subtotal),
    })),
    subtotal: Number(sale.subtotal ?? sale.total),
    discount: Number(sale.discount ?? 0),
    total: Number(sale.total),
    payment_method: sale.payment_method,
    amount_paid: Number(sale.amount_paid ?? sale.total),
    change: Math.max(0, Number(sale.amount_paid ?? sale.total) - Number(sale.total)),
    synced: true,
    edited: Boolean(sale.updated_at),
  };

  if (editing) {
    return (
      <ReceiptEditorModal
        mode="sale"
        initial={{
          id: sale.id,
          reference: sale.receipt_number || `#${sale.id}`,
          customer_name: sale.customer_name,
          customer_phone: sale.customer_phone,
          payment_method: sale.payment_method,
          amount_paid: Number(sale.amount_paid ?? sale.total),
          payment_reference: sale.payment_reference,
          discount: Number(sale.discount ?? 0),
          edit_reason: sale.edit_reason,
          items: sale.items,
        }}
        onClose={() => setEditing(false)}
        onSaved={(updated) => {
          setEditing(false);
          onUpdated(updated);
        }}
      />
    );
  }

  if (showReceipt) {
    return (
      <ReceiptModal
        receipt={receipt}
        onClose={onClose}
        closeLabel={t('common.close')}
        onEdit={() => {
          setShowReceipt(false);
          setEditing(true);
        }}
      />
    );
  }

  return (
    <div
      className="sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="sale-detail-title">
        <div className="sticky top-0 bg-white flex items-center justify-between px-5 py-4 border-b border-black/5 z-10">
          <div className="min-w-0">
            <h2 id="sale-detail-title" className="font-display font-bold text-lg truncate">
              {sale.receipt_number || t('dash.saleNumber', { id: sale.id })}
            </h2>
            <p className="text-xs text-ink/50">
              {t('sales.dateAt', { date: formatDate(sale.created_at), time: formatTime(sale.created_at) })}
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40 shrink-0" aria-label={t('common.close')}>
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <Detail label={t('sales.seller')} value={sale.seller_name} />
            <Detail label={t('sales.payment')} value={paymentLabel(sale.payment_method, t)} />
            <Detail label={t('sales.transactionId')} value={`#${sale.id}`} />
            <Detail label={t('sales.status')} value={sale.status === 'completed' ? t('sales.completed') : sale.status} />
            {sale.customer_name && <Detail label={t('sales.customer')} value={sale.customer_name} />}
            {sale.customer_phone && <Detail label={t('customers.phone')} value={sale.customer_phone} />}
          </div>

          <div>
            <div className="label">{t('sales.items')}</div>
            <div className="divide-y divide-black/5 border-y border-black/5">
              {(sale?.items || []).map((item, i) => (
                <div key={i} className="flex justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <div className="truncate">{item.product_name}</div>
                    <div className="text-xs text-ink/50">
                      {Number(item.quantity)} × {formatMoney(item.unit_price)}
                    </div>
                  </div>
                  <div className="font-semibold tabular-nums shrink-0">{formatMoney(item.subtotal)}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1 text-sm">
            {Number(sale.discount) > 0 && (
              <>
                <SummaryRow label={t('pos.subtotal')} value={formatMoney(sale.subtotal)} />
                <SummaryRow label={t('pos.discount')} value={`− ${formatMoney(sale.discount)}`} />
                {sale.discount_over_limit && (
                  <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                    <AlertTriangle size={12} aria-hidden="true" />
                    {t('sales.discountOverLimitDetail')}
                  </p>
                )}
              </>
            )}
            <div className="flex justify-between font-display font-extrabold text-lg pt-1">
              <span>{t('pos.total')}</span>
              <span className="tabular-nums">{formatMoney(sale.total)}</span>
            </div>
            {sale.updated_at && (
              <div className="rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-800/60 px-3 py-2 text-xs text-sky-800 dark:text-sky-200 space-y-0.5">
                <div className="font-semibold">
                  {t('sales.editedByAt', {
                    name: sale.edited_by_name || sale.seller_name,
                    date: formatDateTime(sale.updated_at),
                  })}
                </div>
                {sale.edit_reason && <div className="opacity-80">{sale.edit_reason}</div>}
              </div>
            )}
          </div>
        </div>

        <div className="sticky bottom-0 bg-white dark:bg-stone-900 border-t border-black/5 p-4 pb-safe grid grid-cols-2 gap-2">
          {sale.id > 0 && (
            <button type="button" onClick={() => setEditing(true)} className="btn-secondary !py-3 text-sm">
              <Pencil size={15} /> {t('sales.editReceipt')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowReceipt(true)}
            className={`btn-primary !py-3 text-sm ${!(sale.id > 0) ? 'col-span-2' : ''}`}
          >
            <ReceiptText size={15} /> {t('sales.viewReceipt')}
          </button>
        </div>
      </div>
    </div>
  );
}

function ProformaDetailModal({
  proforma,
  actor,
  onClose,
  onUpdated,
  onConverted,
  onDeleted,
}: {
  proforma: ProformaDetail;
  actor?: { id?: number; name?: string };
  onClose: () => void;
  onUpdated: (updated: ProformaDetail) => void;
  onConverted: () => void;
  onDeleted: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [showPrint, setShowPrint] = useState(false);
  const [convertMethod, setConvertMethod] = useState('cash');
  const [converting, setConverting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const receipt: ReceiptData = {
    proforma_id: proforma.id,
    receipt_number: proforma.proforma_number,
    created_at: proforma.created_at,
    seller_name: proforma.seller_name,
    customer_name: proforma.customer_name || undefined,
    customer_phone: proforma.customer_phone || undefined,
    is_proforma: true,
    valid_until: proforma.valid_until || undefined,
    items: (proforma.items || []).map((i) => ({
      product_name: i.product_name,
      quantity: Number(i.quantity),
      unit_price: Number(i.unit_price),
      subtotal: Number(i.subtotal),
    })),
    subtotal: Number(proforma.subtotal ?? proforma.total),
    discount: Number(proforma.discount ?? 0),
    total: Number(proforma.total),
    payment_method: 'cash',
  };

  async function handleConvert() {
    setConverting(true);
    try {
      if (proforma.id < 0) {
        const res = await convertOfflineProformaToSale(proforma.id, convertMethod as PaymentMethod, actor);
        toast.success(t('proforma.convertedSuccess', { ref: res.receipt_number }));
        onConverted();
        return;
      }
      try {
        const res = await api.post<{ ok: boolean; sale: { receipt_number: string } }>(
          `/proformas/${proforma.id}/convert`,
          { payment_method: convertMethod },
          { timeout: 10_000, noRetry: true }
        );
        toast.success(t('proforma.convertedSuccess', { ref: res.sale?.receipt_number || '' }));
        onConverted();
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        const res = await convertOfflineProformaToSale(proforma.id, convertMethod as PaymentMethod, actor);
        toast.success(t('proforma.convertedSuccess', { ref: res.receipt_number }));
        onConverted();
      }
    } catch (err: any) {
      toast.error(err?.message || t('sales.saveFailed'));
    } finally {
      setConverting(false);
    }
  }

  async function handleDelete() {
    if (!window.confirm(t('proforma.deleteConfirm'))) return;
    setDeleting(true);
    try {
      if (proforma.id < 0) {
        await deleteOfflineProforma(proforma.id);
      } else {
        try {
          await api.del(`/proformas/${proforma.id}`, { timeout: 6_000, noRetry: true });
          await db.proformas.delete(proforma.id).catch(() => {});
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          await deleteOfflineProforma(proforma.id);
        }
      }
      toast.success(t('proforma.deletedSuccess'));
      onDeleted();
    } catch (err: any) {
      toast.error(err?.message || t('sales.saveFailed'));
    } finally {
      setDeleting(false);
    }
  }

  if (editing) {
    return (
      <ReceiptEditorModal
        mode="proforma"
        initial={{
          id: proforma.id,
          reference: proforma.proforma_number,
          customer_name: proforma.customer_name,
          customer_phone: proforma.customer_phone,
          discount: Number(proforma.discount ?? 0),
          valid_until: proforma.valid_until,
          note: proforma.note,
          items: proforma.items,
        }}
        onClose={() => setEditing(false)}
        onSaved={(updated) => {
          setEditing(false);
          onUpdated(updated);
        }}
      />
    );
  }

  if (showPrint) {
    return (
      <ReceiptModal
        receipt={receipt}
        onClose={() => setShowPrint(false)}
        closeLabel={t('common.close')}
        onEdit={
          proforma.status === 'open'
            ? () => {
                setShowPrint(false);
                setEditing(true);
              }
            : undefined
        }
      />
    );
  }

  return (
    <div
      className="sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="proforma-detail-title">
        <div className="sticky top-0 bg-white dark:bg-stone-900 flex items-center justify-between px-5 py-4 border-b border-black/5 z-10">
          <div className="min-w-0">
            <h2 id="proforma-detail-title" className="font-display font-bold text-lg truncate">
              {proforma.proforma_number}
            </h2>
            <p className="text-xs text-ink/50">
              {t('sales.dateAt', { date: formatDate(proforma.created_at), time: formatTime(proforma.created_at) })}
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={deleting}
              onClick={handleDelete}
              className="p-1.5 text-ink/40 hover:text-rose-600"
              aria-label={t('common.remove')}
            >
              <Trash2 size={17} />
            </button>
            <button onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label={t('common.close')}>
              <X size={20} />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <Detail label={t('sales.seller')} value={proforma.seller_name} />
            <Detail
              label={t('sales.status')}
              value={
                proforma.status === 'converted'
                  ? t('proforma.statusConverted')
                  : proforma.status === 'cancelled'
                    ? t('proforma.statusCancelled')
                    : t('proforma.statusOpen')
              }
            />
            {proforma.customer_name && <Detail label={t('sales.customer')} value={proforma.customer_name} />}
            {proforma.customer_phone && <Detail label={t('customers.phone')} value={proforma.customer_phone} />}
            {proforma.valid_until && <Detail label={t('proforma.validUntil')} value={formatDate(proforma.valid_until)} />}
          </div>

          {proforma.note && (
            <div className="inset-well p-3 text-xs text-ink/70">{proforma.note}</div>
          )}

          <div>
            <div className="label">{t('sales.items')}</div>
            <div className="divide-y divide-black/5 border-y border-black/5">
              {(proforma.items || []).map((item, i) => (
                <div key={i} className="flex justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <div className="truncate">{item.product_name}</div>
                    <div className="text-xs text-ink/50">
                      {Number(item.quantity)} × {formatMoney(item.unit_price)}
                    </div>
                  </div>
                  <div className="font-semibold tabular-nums shrink-0">{formatMoney(item.subtotal)}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1 text-sm">
            {Number(proforma.discount) > 0 && (
              <>
                <SummaryRow label={t('pos.subtotal')} value={formatMoney(proforma.subtotal)} />
                <SummaryRow label={t('pos.discount')} value={`− ${formatMoney(proforma.discount)}`} />
              </>
            )}
            <div className="flex justify-between font-display font-extrabold text-lg pt-1">
              <span>{t('receipt.proformaTotal')}</span>
              <span className="tabular-nums">{formatMoney(proforma.total)}</span>
            </div>
          </div>

          {proforma.status === 'open' && (
            <div className="inset-well p-3.5 space-y-2">
              <div className="text-xs font-bold">{t('proforma.convertButton')}</div>
              <div className="flex items-center gap-2">
                <select
                  value={convertMethod}
                  onChange={(e) => setConvertMethod(e.target.value)}
                  className="input !py-2 text-xs flex-1"
                  aria-label={t('sales.payment')}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {paymentLabel(m, t)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={converting}
                  onClick={handleConvert}
                  className="pill-action !py-2 !px-3.5 text-xs shrink-0"
                >
                  {converting ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                  <span>{converting ? t('proforma.converting') : t('proforma.convertButton')}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="sticky bottom-0 bg-white dark:bg-stone-900 border-t border-black/5 p-4 pb-safe grid grid-cols-2 gap-2">
          {proforma.status === 'open' && (
            <button type="button" onClick={() => setEditing(true)} className="btn-secondary !py-3 text-sm">
              <Pencil size={15} /> {t('proforma.editButton')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowPrint(true)}
            className={`btn-primary !py-3 text-sm ${proforma.status !== 'open' ? 'col-span-2' : ''}`}
          >
            <ReceiptText size={15} /> {t('proforma.viewPrint')}
          </button>
        </div>
      </div>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-ink/50">{label}</div>
      <div className="font-semibold">{value}</div>
    </div>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-ink/60">
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
