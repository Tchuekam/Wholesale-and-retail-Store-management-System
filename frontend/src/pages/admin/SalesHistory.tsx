import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search, X, ReceiptText, ChevronRight, Filter, ChevronLeft } from 'lucide-react';
import { api } from '../../lib/api';
import { formatMoney, formatDateTime, formatTime, formatDate, paymentLabel, localIsoDate, daysAgoLocalIso } from '../../lib/format';
import { ReceiptModal } from '../../components/Receipt';
import { SkeletonList } from '../../components/ui/Skeleton';
import { BlockingSpinner } from '../../components/ui/ConfirmDialog';
import type { ReceiptData } from '../../lib/receipt';
import { useT } from '../../lib/i18n';

interface SaleRow {
  id: number;
  receipt_number: string | null;
  subtotal: string;
  discount: string;
  total: string;
  payment_method: string;
  amount_paid: string;
  status: string;
  created_at: string;
  synced_at: string;
  seller_name: string;
  customer_name?: string | null;
  customer_phone?: string | null;
  item_count: string;
}

interface SaleDetail extends SaleRow {
  seller_id: number;
  items: { product_name: string; quantity: string; unit_price: string; subtotal: string }[];
}

interface Staff {
  id: number;
  name: string;
}

const PAGE_SIZE = 25;

function todayISO() {
  return localIsoDate();
}
function daysAgoISO(days: number) {
  return daysAgoLocalIso(days);
}

export default function SalesHistory() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const [sales, setSales] = useState<SaleRow[]>([]);
  const [total, setTotal] = useState(0);
  const [revenue, setRevenue] = useState(0);
  const [offset, setOffset] = useState(0);
  const [range, setRange] = useState<'today' | '7d' | '30d' | 'all'>('7d');

  const ranges = [
    { key: 'today', label: t('sales.today'), from: () => todayISO() },
    { key: '7d', label: t('sales.last7'), from: () => daysAgoISO(6) },
    { key: '30d', label: t('sales.last30'), from: () => daysAgoISO(29) },
    { key: 'all', label: t('sales.allTime'), from: () => '' },
  ] as const;

  const [sellerId, setSellerId] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('');
  const [query, setQuery] = useState('');
  const [staff, setStaff] = useState<Staff[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SaleDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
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
      if (query.trim()) search.set('q', query.trim());

      const res = await api.get<{ sales: SaleRow[]; total: number; revenue: number }>(
        `/reports/sales/list?${search}`
      );
      setSales(Array.isArray(res?.sales) ? res.sales : []);
      setTotal(res?.total || 0);
      setRevenue(res?.revenue || 0);
    } catch (err: any) {
      setError(err.message || 'Could not load sales');
    } finally {
      setLoading(false);
    }
  }, [range, offset, sellerId, paymentMethod, query]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    api
      .get<Staff[]>('/auth/sellers')
      .then((s) => setStaff(Array.isArray(s) ? s : []))
      .catch(() => setStaff([]));
  }, []);

  const openSale = useCallback(
    async (id: number) => {
      setLoadingDetail(true);
      try {
        setDetail(await api.get<SaleDetail>(`/reports/sales/${id}`));
      } catch (err: any) {
        setError(err.message || 'Could not open that sale');
      } finally {
        setLoadingDetail(false);
      }
    },
    []
  );

  useEffect(() => {
    const openId = params.get('open');
    if (openId) {
      openSale(Number(openId));
      params.delete('open');
      setParams(params, { replace: true });
    }
  }, []);

  function resetFilters() {
    setRange('7d');
    setSellerId('');
    setPaymentMethod('');
    setQuery('');
    setOffset(0);
  }

  const filtersActive = range !== '7d' || sellerId !== '' || paymentMethod !== '' || query.trim() !== '';
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-3 max-w-5xl">
      <div>
        <h1 className="font-display font-extrabold text-xl sm:text-2xl">{t('sales.title')}</h1>
        <p className="text-xs text-ink/40 mt-0.5">
          {t('sales.count', { count: total, amount: formatMoney(revenue) })}
        </p>
      </div>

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
            placeholder="Search receipt, customer name or phone…"
            className="input pl-9 pr-9"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="absolute right-1 top-1/2 -translate-y-1/2 p-2.5 text-ink/40"
              aria-label="Clear search"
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
        </div>

        <div className="grid grid-cols-2 gap-2">
          {staff.length > 0 && (
            <select
              className="input !py-2 text-sm"
              value={sellerId}
              onChange={(e) => {
                setSellerId(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">All sellers</option>
              {(staff || []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
          <select
            className="input !py-2 text-sm"
            value={paymentMethod}
            onChange={(e) => {
              setPaymentMethod(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All payments</option>
            <option value="cash">Cash</option>
            <option value="momo">MTN MoMo</option>
            <option value="om">Orange Money</option>
            <option value="card">Card</option>
            <option value="credit">Credit</option>
            <option value="other">Other</option>
          </select>
        </div>
      </div>

      {loading ? (
        <SkeletonList rows={8} />
      ) : error ? (
        <div className="card p-8 text-center">
          <div className="font-semibold mb-1">Could not load sales</div>
          <p className="text-sm text-ink/50 mb-4">{error}</p>
          <button onClick={load} className="btn-primary mx-auto">
            Retry
          </button>
        </div>
      ) : (sales || []).length === 0 ? (
        <div className="card p-10 text-center flex flex-col items-center gap-2">
          <ReceiptText size={28} className="text-ink/20" />
          <div className="font-semibold text-sm">No sales found</div>
          <p className="text-sm text-ink/40 max-w-xs">
            {filtersActive ? 'Try a wider date range or clear the filters.' : 'Sales appear here as sellers complete them.'}
          </p>
          {filtersActive && (
            <button onClick={resetFilters} className="btn-ghost mt-2">
              <Filter size={14} /> Clear filters
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="card divide-y divide-black/5">
            {(sales || []).map((s) => (
              <button
                key={s.id}
                onClick={() => openSale(s.id)}
                className="w-full flex items-center gap-3 px-3.5 py-3 text-left active:bg-black/[0.02]"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-sm truncate">{s.receipt_number || `Sale #${s.id}`}</div>
                  <div className="text-xs text-ink/40 truncate">
                    {formatDateTime(s.created_at)} · {s.seller_name}
                  </div>
                  <div className="text-xs text-ink/40 truncate">
                    {s.item_count} item{Number(s.item_count) !== 1 ? 's' : ''} · {paymentLabel(s.payment_method, t)}
                    {Number(s.discount) > 0 && ` · −${formatMoney(s.discount)}`}
                  </div>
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
                <ChevronLeft size={14} /> Previous
              </button>
              <span className="text-xs text-ink/40 tabular-nums">
                Page {page} of {pageCount}
              </span>
              <button
                onClick={() => setOffset(offset + PAGE_SIZE)}
                disabled={offset + PAGE_SIZE >= total}
                className="btn-ghost !py-2 !px-3 text-xs"
              >
                Next <ChevronRight size={14} />
              </button>
            </div>
          )}
        </>
      )}

      {loadingDetail && <BlockingSpinner />}

      {detail && <SaleDetailModal sale={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function SaleDetailModal({ sale, onClose }: { sale: SaleDetail; onClose: () => void }) {
  const [showReceipt, setShowReceipt] = useState(false);

  const receipt: ReceiptData = {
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
  };

  if (showReceipt) {
    return <ReceiptModal receipt={receipt} onClose={onClose} closeLabel="Close" />;
  }

  return (
    <div className="sheet-backdrop">
      <div className="sheet">
        <div className="sticky top-0 bg-white flex items-center justify-between px-5 py-4 border-b border-black/5 z-10">
          <div className="min-w-0">
            <h2 className="font-display font-bold text-lg truncate">{sale.receipt_number || `Sale #${sale.id}`}</h2>
            <p className="text-xs text-ink/40">
              {formatDate(sale.created_at)} at {formatTime(sale.created_at)}
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40 shrink-0" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <Detail label="Seller" value={sale.seller_name} />
            <Detail label="Payment" value={paymentLabel(sale.payment_method)} />
            <Detail label="Transaction ID" value={`#${sale.id}`} />
            <Detail label="Status" value={sale.status === 'completed' ? 'Completed' : sale.status} />
            {sale.customer_name && <Detail label="Customer" value={sale.customer_name} />}
            {sale.customer_phone && <Detail label="Phone" value={sale.customer_phone} />}
          </div>

          <div>
            <div className="label">Items</div>
            <div className="divide-y divide-black/5 border-y border-black/5">
              {(sale?.items || []).map((item, i) => (
                <div key={i} className="flex justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <div className="truncate">{item.product_name}</div>
                    <div className="text-xs text-ink/40">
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
                <SummaryRow label="Subtotal" value={formatMoney(sale.subtotal)} />
                <SummaryRow label="Discount" value={`− ${formatMoney(sale.discount)}`} />
              </>
            )}
            <div className="flex justify-between font-display font-extrabold text-lg pt-1">
              <span>Total</span>
              <span className="tabular-nums">{formatMoney(sale.total)}</span>
            </div>
          </div>
        </div>

        <div className="sticky bottom-0 bg-white border-t border-black/5 p-4 pb-safe">
          <button onClick={() => setShowReceipt(true)} className="btn-primary w-full !py-3.5">
            <ReceiptText size={16} /> View receipt
          </button>
        </div>
      </div>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-ink/40">{label}</div>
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
