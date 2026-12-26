import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ShoppingCart, Truck, PackageX, Plus, Check, Loader2, RefreshCw,
  ChevronRight, X, PackageCheck, Building2, Camera, WifiOff,
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../../lib/api';
import {
  getOfflinePurchasingSuggestions,
  getOfflineSuppliers,
  saveOfflineSupplier,
  cacheOnlineSuppliers,
} from '../../lib/offlineData';
import { formatMoney, formatNumber, formatDate } from '../../lib/format';
import { PageHeader, EmptyState } from '../../components/ui/Surface';
import { SkeletonList } from '../../components/ui/Skeleton';
import { useToast } from '../../components/ui/Toast';
import { useT, type TranslationKey } from '../../lib/i18n';
import { ReceiptScanner } from '../../components/ReceiptScanner';
import { useLiveRefresh } from '../../lib/liveSync';

/**
 * PROCUREMENT — from "you are running out" to a purchase order that has been
 * placed and received, without the merchant doing the arithmetic.
 *
 * Three tabs: what to buy (forecast-driven suggestions), the orders themselves,
 * and the suppliers behind them.
 */

interface Line {
  product_id: number;
  name: string;
  unit: string;
  stock: number;
  velocity: number;
  days_to_stockout: number | null;
  suggested_quantity: number;
  unit_cost: number;
  estimated_cost: number;
  status: string;
  supplier_id: number | null;
  supplier_name: string | null;
  idle_value: number;
  days_since_last_sale: number | null;
}

interface Group {
  supplier_id: number | null;
  supplier_name: string | null;
  lines: Line[];
  estimated_total: number;
}

interface Suggestions {
  groups: Group[];
  total_lines: number;
  estimated_total: number;
  dead_stock: Line[];
  dead_stock_value: number;
}

interface Supplier {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  lead_time_days: number;
  product_count: string;
  order_count: string;
}

interface Order {
  id: number;
  reference: string | null;
  status: string;
  supplier_name: string | null;
  expected_total: string;
  created_at: string;
  line_count: string;
  created_by_name: string | null;
}

interface OrderDetail extends Order {
  note: string | null;
  supplier_phone: string | null;
  items: {
    id: number;
    product_name: string;
    quantity_ordered: string;
    quantity_received: string;
    unit_cost: string;
    unit: string | null;
    current_stock: string | null;
  }[];
}

const STATUS_TONE: Record<string, string> = {
  draft: 'badge-neutral',
  sent: 'badge-info',
  partial: 'badge-warning',
  received: 'badge-success',
  cancelled: 'badge-danger',
};

const LINE_TONE: Record<string, string> = {
  out_of_stock: 'bg-danger-soft text-danger',
  critical: 'bg-danger-soft text-danger',
  reorder: 'bg-amber-400/15 text-amber-600',
  dead: 'bg-ink/[0.06] text-ink/60',
  slow: 'bg-ink/[0.06] text-ink/60',
};

type Tab = 'suggestions' | 'orders' | 'suppliers';

export default function Purchasing() {
  const t = useT();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('suggestions');

  const [suggestions, setSuggestions] = useState<Suggestions | null>(null);
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [suppliers, setSuppliers] = useState<Supplier[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [openOrder, setOpenOrder] = useState<OrderDetail | null>(null);
  const [receiptScanOpen, setReceiptScanOpen] = useState(false);

  // Quantities the merchant has overridden on the suggestions tab.
  const [edits, setEdits] = useState<Record<number, number>>({});

  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    if (opts?.quiet !== true) setLoading(true);
    setLoadError(null);
    try {
      const [s, o, sup] = await Promise.all([
        api.get<Suggestions>('/purchasing/suggestions', { timeout: 5000 }),
        api.get<Order[]>('/purchasing/orders', { timeout: 5000 }),
        api.get<Supplier[]>('/purchasing/suppliers', { timeout: 5000 }),
      ]);
      const supList = Array.isArray(sup) ? sup : [];
      await cacheOnlineSuppliers(supList).catch(() => {});
      setSuggestions(s || null);
      setOrders(Array.isArray(o) ? o : []);
      setSuppliers(supList);
      setOffline(false);
    } catch (err: any) {
      if (shouldFallBackOffline(err)) {
        try {
          const [localSugg, localSups] = await Promise.all([
            getOfflinePurchasingSuggestions(),
            getOfflineSuppliers(),
          ]);
          setSuggestions(localSugg as any);
          setOrders([]);
          setSuppliers(localSups as any);
          setOffline(true);
          return;
        } catch {}
      }
      setLoadError(err?.message || t('purchasing.loadFailed'));
      toast.error(err?.message || t('purchasing.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [toast, t]);

  useEffect(() => {
    load();
  }, [load]);

  useLiveRefresh(['purchasing', 'catalog', 'inventory'], () => load({ quiet: true }));

  const qtyFor = (line: Line) => edits[line.product_id] ?? line.suggested_quantity;

  const createOrder = async (group: Group) => {
    setBusy(true);
    try {
      const items = (group?.lines || [])
        .map((l) => ({ product_id: l.product_id, quantity: qtyFor(l), unit_cost: l.unit_cost }))
        .filter((i) => i && i.quantity > 0);
      if (items.length === 0) {
        toast.error(t('purchasing.nothingToOrder'));
        return;
      }
      await api.post('/purchasing/orders', { supplier_id: group.supplier_id, items });
      toast.success(t('purchasing.orderCreated', { count: items.length }));
      setEdits({});
      await load();
      setTab('orders');
    } catch (err: any) {
      toast.error(err?.message || t('purchasing.orderFailed'));
    } finally {
      setBusy(false);
    }
  };

  const openDetail = async (id: number) => {
    try {
      setOpenOrder(await api.get<OrderDetail>(`/purchasing/orders/${id}`));
    } catch (err: any) {
      toast.error(err?.message || t('purchasing.loadFailed'));
    }
  };

  return (
    <div className="space-y-4 max-w-5xl">
      <PageHeader
        title={t('purchasing.title')}
        subtitle={t('purchasing.subtitle')}
        actions={
          <div className="flex items-center gap-2">
            <button onClick={() => setReceiptScanOpen(true)} className="btn-success !py-2 !px-3 !min-h-[40px] text-xs">
              <Camera size={14} />
              {t('dues.snapReceipt')}
            </button>
            <button onClick={() => load()} disabled={loading} className="btn-ghost !py-2 !px-3 !min-h-[40px] text-xs">
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              {t('common.refresh')}
            </button>
          </div>
        }
      />

      {/* Tabs */}
      {offline && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200/70 flex items-center gap-2 text-xs text-amber-900 font-medium">
          <WifiOff size={14} className="shrink-0 text-amber-600" />
          <span className="flex-1">{t('dash.offlineNotice')}</span>
          <button onClick={() => load()} className="shrink-0 font-bold underline">
            {t('common.retry')}
          </button>
        </div>
      )}
      <div className="flex gap-1 border-b border-black/5 overflow-x-auto scrollbar-none -mx-3 px-3 sm:mx-0 sm:px-0">
        {(
          [
            ['suggestions', 'purchasing.tabSuggestions', ShoppingCart],
            ['orders', 'purchasing.tabOrders', Truck],
            ['suppliers', 'purchasing.tabSuppliers', Building2],
          ] as [Tab, TranslationKey, React.ComponentType<any>][]
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`flex items-center gap-1.5 px-3 py-2.5 text-sm font-semibold border-b-2 -mb-px whitespace-nowrap shrink-0 transition ${tab === id ? 'border-royal-600 text-royal-600' : 'border-transparent text-ink/40 hover:text-ink/70'
              }`}
          >
            <Icon size={16} /> {t(label)}
          </button>
        ))}
      </div>

      {loading && <SkeletonList rows={5} />}

      {!loading && loadError && (
        <div className="card p-8 text-center max-w-md mx-auto">
          <div className="font-semibold mb-1">{t('purchasing.loadFailed')}</div>
          <p className="text-sm text-ink/50 mb-4">{loadError}</p>
          <button onClick={() => load()} className="btn-primary mx-auto">
            <RefreshCw size={14} /> {t('common.retry')}
          </button>
        </div>
      )}

      {/* ---------------- SUGGESTIONS ---------------- */}
      {!loading && !loadError && tab === 'suggestions' && suggestions && (
        <div className="space-y-4">
          {suggestions.total_lines > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <Figure label={t('purchasing.linesToOrder')} value={String(suggestions.total_lines)} />
              <Figure label={t('purchasing.estimatedCost')} value={formatMoney(suggestions.estimated_total)} />
              <Figure label={t('purchasing.idleCapital')} value={formatMoney(suggestions.dead_stock_value)} />
            </div>
          )}

          {(suggestions?.groups || []).length === 0 ? (
            <div className="card">
              <EmptyState icon={PackageCheck} title={t('purchasing.allStocked')} body={t('purchasing.allStockedBody')} />
            </div>
          ) : (
            (suggestions?.groups || []).map((group) => (
              <div key={group.supplier_id ?? 'none'} className="card overflow-hidden">
                <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-black/5">
                  <Building2 size={16} className="text-ink/40 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="font-display font-bold text-sm truncate">
                      {group.supplier_name || t('purchasing.noSupplier')}
                    </div>
                    <div className="text-[11px] text-ink/40">
                      {t('purchasing.groupSummary', {
                        count: (group?.lines || []).length,
                        total: formatMoney(group.estimated_total),
                      })}
                    </div>
                  </div>
                  <button onClick={() => createOrder(group)} disabled={busy} className="btn-primary !min-h-[38px] text-xs shrink-0">
                    {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                    {t('purchasing.createOrder')}
                  </button>
                </div>

                <div className="divide-y divide-black/5">
                  {(group?.lines || []).map((line) => (
                    <div key={line.product_id} className="flex items-center gap-3 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium truncate">{line.name}</div>
                        <div className="text-[11px] text-ink/40">
                          {t('purchasing.lineDetail', {
                            stock: formatNumber(line.stock, 0),
                            unit: line.unit,
                            days: line.days_to_stockout == null ? '—' : formatNumber(line.days_to_stockout, 1),
                            velocity: formatNumber(line.velocity, 2),
                          })}
                        </div>
                      </div>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${LINE_TONE[line.status] || ''}`}>
                        {t(`copilot.status_${line.status}` as TranslationKey)}
                      </span>
                      <input
                        type="number"
                        min={0}
                        value={qtyFor(line)}
                        onChange={(e) =>
                          setEdits((prev) => ({ ...prev, [line.product_id]: Math.max(0, Number(e.target.value) || 0) }))
                        }
                        className="input !w-20 !min-h-[36px] text-sm text-right tabular-nums shrink-0"
                        aria-label={t('purchasing.quantity')}
                      />
                      <div className="w-24 text-right text-sm font-semibold tabular-nums shrink-0 hidden sm:block">
                        {formatMoney(qtyFor(line) * line.unit_cost)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}

          {/* Dead stock — capital that should be freed, not ordered */}
          {(suggestions?.dead_stock || []).length > 0 && (
            <div className="card overflow-hidden">
              <div className="flex items-center gap-2 px-4 py-3 border-b border-black/5">
                <PackageX size={16} className="text-ink/40" />
                <h2 className="font-display font-bold text-sm">{t('purchasing.deadStock')}</h2>
                <span className="ml-auto text-xs text-ink/40">{formatMoney(suggestions?.dead_stock_value || 0)}</span>
              </div>
              <div className="divide-y divide-black/5">
                {(suggestions?.dead_stock || []).slice(0, 10).map((line) => (
                  <div key={line.product_id} className="flex items-center gap-3 px-4 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate">{line.name}</div>
                      <div className="text-[11px] text-ink/40">
                        {t('purchasing.deadDetail', {
                          days: line.days_since_last_sale == null ? '—' : formatNumber(line.days_since_last_sale, 0),
                          stock: formatNumber(line.stock, 0),
                          unit: line.unit,
                        })}
                      </div>
                    </div>
                    <div className="text-sm font-semibold tabular-nums shrink-0">{formatMoney(line.idle_value)}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ---------------- ORDERS ---------------- */}
      {!loading && !loadError && tab === 'orders' && (
        <div className="card overflow-hidden">
          {(orders || []).length === 0 ? (
            <EmptyState icon={Truck} title={t('purchasing.noOrders')} body={t('purchasing.noOrdersBody')} />
          ) : (
            <div className="divide-y divide-black/5">
              {(orders || []).map((o) => (
                <button
                  key={o.id}
                  onClick={() => openDetail(o.id)}
                  className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-black/[0.02]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold truncate">{o.reference || `#${o.id}`}</div>
                    <div className="text-xs text-ink/40 truncate">
                      {o.supplier_name || t('purchasing.noSupplier')} · {formatDate(o.created_at)} ·{' '}
                      {t('purchasing.lineCount', { count: o.line_count })}
                    </div>
                  </div>
                  {/* On a phone the status sits under the amount, so the order's
                      reference keeps enough room to be read. */}
                  <div className="shrink-0 flex flex-col items-end gap-1 sm:flex-row-reverse sm:items-center sm:gap-3">
                    <div className="text-sm font-bold tabular-nums">{formatMoney(o.expected_total)}</div>
                    <span className={`badge ${STATUS_TONE[o.status] || 'badge-neutral'}`}>
                      {t(`purchasing.status_${o.status}` as TranslationKey)}
                    </span>
                  </div>
                  <ChevronRight size={16} className="text-ink/20 shrink-0" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ---------------- SUPPLIERS ---------------- */}
      {!loading && !loadError && tab === 'suppliers' && (
        <SupplierTab suppliers={suppliers} onChanged={load} />
      )}

      {openOrder && <ReceiveModal order={openOrder} onClose={() => setOpenOrder(null)} onDone={load} />}
      {receiptScanOpen && (
        <ReceiptScanner
          onClose={() => setReceiptScanOpen(false)}
          onCommitted={() => {
            load();
          }}
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="card p-3">
      <div className="text-xs text-ink/50">{label}</div>
      <div className="font-display font-bold text-lg tabular-nums">{value}</div>
    </div>
  );
}

function SupplierTab({ suppliers, onChanged }: { suppliers: Supplier[] | null; onChanged: () => void }) {
  const t = useT();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', lead_time_days: 3 });
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setBusy(true);
    try {
      try {
        await api.post('/purchasing/suppliers', form, { timeout: 5000 });
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        await saveOfflineSupplier(form);
      }
      toast.success(t('purchasing.supplierAdded'));
      setForm({ name: '', phone: '', lead_time_days: 3 });
      setAdding(false);
      onChanged();
    } catch (err: any) {
      toast.error(err?.message || t('purchasing.supplierFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {adding ? (
        <form onSubmit={save} className="card p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="label">{t('purchasing.supplierName')}</label>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="input"
                required
                maxLength={120}
                autoFocus
              />
            </div>
            <div>
              <label className="label">{t('purchasing.supplierPhone')}</label>
              <input
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="input"
                maxLength={40}
              />
            </div>
            <div>
              <label className="label">{t('purchasing.leadTime')}</label>
              <input
                type="number"
                min={0}
                max={365}
                value={form.lead_time_days}
                onChange={(e) => setForm({ ...form, lead_time_days: Number(e.target.value) || 0 })}
                className="input"
              />
            </div>
          </div>
          <p className="text-xs text-ink/40">{t('purchasing.leadTimeHint')}</p>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="btn-primary !min-h-[40px] text-sm">
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} {t('common.save')}
            </button>
            <button type="button" onClick={() => setAdding(false)} className="btn-ghost !min-h-[40px] text-sm">
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : (
        <button onClick={() => setAdding(true)} className="btn-primary !min-h-[40px] text-sm">
          <Plus size={15} /> {t('purchasing.addSupplier')}
        </button>
      )}

      <div className="card overflow-hidden">
        {!suppliers || suppliers.length === 0 ? (
          <EmptyState icon={Building2} title={t('purchasing.noSuppliers')} body={t('purchasing.noSuppliersBody')} />
        ) : (
          <div className="divide-y divide-black/5">
            {suppliers.map((s) => (
              <div key={s.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold truncate">{s.name}</div>
                  <div className="text-xs text-ink/40 truncate">
                    {s.phone ? `${s.phone} · ` : ''}
                    {t('purchasing.supplierMeta', { products: s.product_count, days: s.lead_time_days })}
                  </div>
                </div>
                <span className="text-xs text-ink/40 shrink-0">
                  {t('purchasing.orderCount', { count: s.order_count })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Receiving sheet — the moment goods physically arrive. */
function ReceiveModal({
  order,
  onClose,
  onDone,
}: {
  order: OrderDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const outstanding = useMemo(
    () =>
      order.items.map((i) => ({
        id: i.id,
        name: i.product_name,
        remaining: Number(i.quantity_ordered) - Number(i.quantity_received),
        ordered: Number(i.quantity_ordered),
        received: Number(i.quantity_received),
        unit: i.unit || '',
      })),
    [order]
  );

  // Default to receiving everything still outstanding — the common case is that
  // the full delivery turned up.
  const [qty, setQty] = useState<Record<number, number>>(() =>
    Object.fromEntries(outstanding.map((i) => [i.id, Math.max(0, i.remaining)]))
  );

  const closed = order.status === 'received' || order.status === 'cancelled';

  const receive = async () => {
    setBusy(true);
    try {
      const lines = Object.entries(qty)
        .map(([item_id, quantity_received]) => ({ item_id: Number(item_id), quantity_received }))
        .filter((l) => l.quantity_received > 0);
      if (lines.length === 0) {
        toast.error(t('purchasing.nothingToReceive'));
        return;
      }
      await api.post(`/purchasing/orders/${order.id}/receive`, { lines });
      toast.success(t('purchasing.received'));
      onDone();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || t('purchasing.receiveFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" onClick={onClose}>
      <div
        className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 bg-white flex items-center gap-2 px-4 py-3 border-b border-black/5">
          <div className="min-w-0 flex-1">
            <div className="font-display font-bold text-sm truncate">{order.reference || `#${order.id}`}</div>
            <div className="text-xs text-ink/40 truncate">{order.supplier_name || t('purchasing.noSupplier')}</div>
          </div>
          <span className={`badge ${STATUS_TONE[order.status] || 'badge-neutral'}`}>
            {t(`purchasing.status_${order.status}` as TranslationKey)}
          </span>
          <button onClick={onClose} className="btn-icon" aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>

        <div className="p-4 space-y-2">
          {outstanding.map((item) => (
            <div key={item.id} className="flex items-center gap-3 rounded-xl border border-black/5 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium truncate">{item.name}</div>
                <div className="text-[11px] text-ink/40">
                  {t('purchasing.receivedOf', {
                    received: formatNumber(item.received, 0),
                    ordered: formatNumber(item.ordered, 0),
                    unit: item.unit,
                  })}
                </div>
              </div>
              {!closed && item.remaining > 0 && (
                <input
                  type="number"
                  min={0}
                  max={item.remaining}
                  value={qty[item.id] ?? 0}
                  onChange={(e) =>
                    setQty((prev) => ({
                      ...prev,
                      [item.id]: Math.max(0, Math.min(Number(e.target.value) || 0, item.remaining)),
                    }))
                  }
                  className="input !w-20 !min-h-[36px] text-sm text-right tabular-nums shrink-0"
                  aria-label={t('purchasing.receiveQty')}
                />
              )}
              {item.remaining <= 0 && <Check size={16} className="text-royal-600 shrink-0" />}
            </div>
          ))}
        </div>

        {!closed && (
          <div className="sticky bottom-0 bg-white px-4 py-3 border-t border-black/5">
            <button onClick={receive} disabled={busy} className="btn-primary w-full">
              {busy ? <Loader2 size={16} className="animate-spin" /> : <PackageCheck size={16} />}
              {t('purchasing.confirmReceive')}
            </button>
            <p className="text-[11px] text-ink/40 text-center mt-2">{t('purchasing.receiveHint')}</p>
          </div>
        )}
      </div>
    </div>
  );
}
