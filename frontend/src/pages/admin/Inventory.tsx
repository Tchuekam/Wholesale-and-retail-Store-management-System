import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Boxes, AlertTriangle, PackageX, History, Plus, Minus, X, Loader2, Search, ArrowDownUp, ScanEye,
  Wallet, Tag, TrendingUp,
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../../lib/api';
import { db } from '../../db/dexie';
import {
  getOfflineProducts,
  adjustOfflineStock,
  cacheOnlineProducts,
  getOfflineStockMovements,
  cacheOnlineStockMovements,
} from '../../lib/offlineData';
import { formatMoney, formatNumber, formatDateTime } from '../../lib/format';
import { useToast } from '../../components/ui/Toast';
import { Skeleton, SkeletonStats, SkeletonList } from '../../components/ui/Skeleton';
import type { ProductRow } from './Products';
import { useT, type TranslationKey } from '../../lib/i18n';
import { useLiveRefresh } from '../../lib/liveSync';

interface Movement {
  id: number;
  type: string;
  quantity: string;
  note: string | null;
  created_at: string;
  balance_after: string | null;
  product_id: number;
  product_name: string;
  unit: string;
  created_by_name: string | null;
}

interface Summary {
  product_count: number;
  total_units: number;
  cost_value: number;
  retail_value: number;
  potential_margin: number;
  low_stock: { id: number; name: string; stock_quantity: string; low_stock_threshold: string; unit: string; supplier: string | null }[];
  out_of_stock: { id: number; name: string; unit: string; supplier: string | null }[];
}

const MOVEMENT_META: Record<string, { label: TranslationKey; badge: string }> = {
  initial: { label: 'inv.type.initial', badge: 'badge badge-neutral' },
  restock: { label: 'inv.type.restock', badge: 'badge badge-success' },
  sale: { label: 'inv.type.sale', badge: 'badge badge-info' },
  damage: { label: 'inv.type.damage', badge: 'badge badge-danger' },
  loss: { label: 'inv.type.loss', badge: 'badge badge-danger' },
  adjustment: { label: 'inv.type.adjustment', badge: 'badge badge-warning' },
  return: { label: 'inv.type.return', badge: 'badge badge-warning' },
};

/** Alert level of a product; 0 is a real setting (never alert), not "unset". */
function alertLevel(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && value !== null && value !== '' ? n : 5;
}

export default function Inventory() {
  const toast = useToast();
  const t = useT();
  const [tab, setTab] = useState<'attention' | 'history'>('attention');

  const tabs = [
    { key: 'attention', label: t('inv.needsAttention') },
    { key: 'history', label: t('inv.stockHistory') },
  ] as const;

  const [summary, setSummary] = useState<Summary | null>(null);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [adjusting, setAdjusting] = useState<ProductRow | null>(null);
  const [picking, setPicking] = useState(false);

  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    if (opts?.quiet !== true) setLoading(true);
    setError(null);
    try {
      const [s, p] = await Promise.all([
        api.get<Summary>('/inventory/summary', { timeout: 4000 }),
        api.get<ProductRow[]>('/products', { timeout: 4000 }),
      ]);
      const prodList = Array.isArray(p) ? p : [];
      await cacheOnlineProducts(prodList as any).catch(() => {});
      setSummary(s);
      setProducts(prodList);
      setOffline(false);
    } catch (apiErr) {
      // This device's copy stands in only when the store computer is out of reach.
      if (!shouldFallBackOffline(apiErr)) {
        setError((apiErr as any)?.message || t('inv.loadFailed'));
        return;
      }
      try {
        const localP = await getOfflineProducts();
        let totalUnits = 0;
        let costValue = 0;
        let retailValue = 0;
        const lowStock: any[] = [];
        const outOfStock: any[] = [];

        for (const prod of localP) {
          const qty = Number(prod.stock_quantity) || 0;
          totalUnits += qty;
          costValue += qty * (Number(prod.cost) || 0);
          retailValue += qty * (Number(prod.price) || 0);

          const threshold = alertLevel(prod.low_stock_threshold);
          if (qty <= 0) {
            outOfStock.push({ id: prod.id, name: prod.name, unit: prod.unit, supplier: prod.supplier });
          } else if (qty <= threshold) {
            lowStock.push({
              id: prod.id,
              name: prod.name,
              stock_quantity: String(qty),
              low_stock_threshold: String(threshold),
              unit: prod.unit,
              supplier: prod.supplier,
            });
          }
        }

        setSummary({
          product_count: localP.length,
          total_units: totalUnits,
          cost_value: costValue,
          retail_value: retailValue,
          potential_margin: retailValue - costValue,
          low_stock: lowStock,
          out_of_stock: outOfStock,
        });
        setProducts(localP as any);
        setOffline(true);
      } catch (err: any) {
        setError(err?.message || t('inv.loadFailed'));
      }
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    setHistoryError(null);
    try {
      const query = typeFilter === 'all' ? '' : `?type=${encodeURIComponent(typeFilter)}`;
      const rows = await api.get<Movement[]>(`/inventory/movements${query}`, { timeout: 4000 });
      const list = Array.isArray(rows) ? rows : [];
      if (typeFilter === 'all') {
        await cacheOnlineStockMovements(list).catch(() => {});
      }
      setMovements(list);
    } catch (err: any) {
      if (shouldFallBackOffline(err)) {
        try {
          const localRows = await getOfflineStockMovements(typeFilter);
          setMovements(localRows);
          setOffline(true);
          return;
        } catch {}
      }
      // Shown in the history tab: an empty list would claim nothing ever moved.
      setHistoryError(err?.message || t('inv.historyFailed'));
    } finally {
      setLoadingHistory(false);
    }
  }, [typeFilter, t]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (tab === 'history') loadHistory();
  }, [tab, loadHistory]);

  useLiveRefresh(['catalog', 'inventory', 'sales', 'purchasing'], () => {
    load({ quiet: true });
    if (tab === 'history') loadHistory();
  });

  if (loading) {
    return (
      <div className="space-y-4 max-w-5xl">
        <Skeleton className="h-7 w-36" />
        <SkeletonStats />
        <SkeletonList rows={6} />
      </div>
    );
  }

  if (error && !summary) {
    return (
      <div className="card p-8 text-center max-w-md mx-auto mt-6" role="alert">
        <div className="font-semibold mb-1">{t('inv.loadFailed')}</div>
        <p className="text-sm text-ink/50 mb-4">{error}</p>
        <button onClick={() => load()} className="btn-primary mx-auto">
          {t('common.retry')}
        </button>
      </div>
    );
  }
  if (!summary) return null;

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display font-extrabold text-xl sm:text-2xl">{t('inv.title')}</h1>
          <p className="text-xs text-ink/40 mt-0.5">
            {t('inv.summary', { products: summary.product_count, units: formatNumber(summary.total_units, 0) })}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Link
            to="/admin/vision"
            className="btn-secondary !px-3"
            title={t('nav.visualCounter')}
            aria-label={t('nav.visualCounter')}
          >
            <ScanEye size={15} />
            <span className="hidden sm:inline">{t('nav.visualCounter')}</span>
          </Link>
          <button onClick={() => setPicking(true)} className="btn-primary shrink-0">
            <ArrowDownUp size={16} /> {t('inv.adjustStock')}
          </button>
        </div>
      </div>

      {offline && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200/70 flex items-center gap-2 text-xs text-amber-900 font-medium">
          <AlertTriangle size={14} className="shrink-0 text-amber-600" />
          <span className="flex-1">{t('inv.offlineNotice')}</span>
          <button onClick={() => load()} className="shrink-0 font-bold underline">
            {t('common.retry')}
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <ValueCard label={t('inv.stockAtCost')} value={formatMoney(summary.cost_value)} icon={Wallet} />
        <ValueCard label={t('inv.stockAtRetail')} value={formatMoney(summary.retail_value)} icon={Tag} />
        <ValueCard label={t('inv.potentialMargin')} value={formatMoney(summary.potential_margin)} icon={TrendingUp} />
        <ValueCard
          label={t('inv.needsAttention')}
          value={String(summary.low_stock.length + summary.out_of_stock.length)}
          icon={AlertTriangle}
          tone="danger"
        />
      </div>

      <div
        className="flex gap-1 border-b border-black/5 -mx-3 px-3 sm:mx-0 sm:px-0 overflow-x-auto scrollbar-none"
        role="tablist"
      >
        {tabs.map((item) => (
          <button
            key={item.key}
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            className={`px-3.5 py-2.5 text-sm font-semibold border-b-2 whitespace-nowrap transition ${
              tab === item.key ? 'border-ink-900 text-ink-900' : 'border-transparent text-ink/50 hover:text-ink/80'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'attention' ? (
        <div className="space-y-4">
          <Section
            title={t('inv.outOfStock')}
            icon={<PackageX size={16} className="text-danger" />}
            count={summary.out_of_stock.length}
            empty={t('inv.nothingOut')}
          >
            {summary.out_of_stock.map((p) => (
              <AttentionRow
                key={p.id}
                name={p.name}
                detail={p.supplier ? t('inv.supplierLabel', { name: p.supplier }) : t('inv.noSupplier')}
                status={<span className="text-danger font-bold text-sm">{t('products.outShort')}</span>}
                onAdjust={() => {
                  const full = products.find((x) => x.id === p.id);
                  if (full) setAdjusting(full);
                }}
              />
            ))}
          </Section>

          <Section
            title={t('inv.runningLow')}
            icon={<AlertTriangle size={16} className="text-amber-600" />}
            count={summary.low_stock.length}
            empty={t('inv.nothingLow')}
          >
            {summary.low_stock.map((p) => (
              <AttentionRow
                key={p.id}
                name={p.name}
                detail={`${t('inv.reorderAt', { count: formatNumber(p.low_stock_threshold), unit: p.unit })}${
                  p.supplier ? ` · ${p.supplier}` : ''
                }`}
                status={
                  <span className="text-amber-600 font-semibold text-sm">
                    {formatNumber(p.stock_quantity)} {p.unit}
                  </span>
                }
                onAdjust={() => {
                  const full = products.find((x) => x.id === p.id);
                  if (full) setAdjusting(full);
                }}
              />
            ))}
          </Section>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex gap-1.5 overflow-x-auto scrollbar-none -mx-1 px-1 pb-0.5">
            <button onClick={() => setTypeFilter('all')} className={typeFilter === 'all' ? 'chip-on' : 'chip-off'}>
              {t('inv.allMovements')}
            </button>
            {Object.entries(MOVEMENT_META).map(([key, meta]) => (
              <button key={key} onClick={() => setTypeFilter(key)} className={typeFilter === key ? 'chip-on' : 'chip-off'}>
                {t(meta.label)}
              </button>
            ))}
          </div>

          {loadingHistory ? (
            <div className="flex justify-center py-12 text-ink/40" role="status" aria-label={t('common.loading')}>
              <Loader2 size={20} className="animate-spin" />
            </div>
          ) : historyError ? (
            <div className="card p-8 text-center" role="alert">
              <div className="font-semibold text-sm mb-1">{t('inv.historyFailed')}</div>
              <p className="text-sm text-ink/50 mb-4">{historyError}</p>
              <button onClick={loadHistory} className="btn-primary mx-auto">
                {t('common.retry')}
              </button>
            </div>
          ) : movements.length === 0 ? (
            <div className="card p-10 text-center flex flex-col items-center gap-2">
              <History size={28} className="text-ink/20" />
              <div className="font-semibold text-sm">{t('inv.noMovements')}</div>
              <p className="text-sm text-ink/50 max-w-xs">{t('inv.noMovementsBody')}</p>
            </div>
          ) : (
            <div className="card divide-y divide-black/5">
              {movements.map((m) => {
                const meta = MOVEMENT_META[m.type];
                const qty = Number(m.quantity);
                return (
                  <div key={m.id} className="px-3.5 py-3 flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-sm truncate">{m.product_name}</span>
                        <span className={meta ? meta.badge : 'badge badge-neutral'}>{meta ? t(meta.label) : m.type}</span>
                      </div>
                      <div className="text-xs text-ink/50 mt-0.5">
                        {formatDateTime(m.created_at)}
                        {m.created_by_name && ` · ${m.created_by_name}`}
                      </div>
                      {m.note && <div className="text-xs text-ink/50 mt-1 italic">{m.note}</div>}
                    </div>
                    <div className="text-right shrink-0">
                      <div
                        className={`font-bold text-sm tabular-nums ${qty >= 0 ? 'text-success' : 'text-danger'}`}
                      >
                        {qty >= 0 ? '+' : ''}
                        {formatNumber(qty)} {m.unit}
                      </div>
                      {m.balance_after != null && (
                        <div className="text-[11px] text-ink/50 tabular-nums">
                          → {formatNumber(m.balance_after)} {m.unit}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {picking && (
        <ProductPicker
          products={products}
          onClose={() => setPicking(false)}
          onPick={(p) => {
            setPicking(false);
            setAdjusting(p);
          }}
        />
      )}

      {adjusting && (
        <AdjustModal
          product={adjusting}
          onClose={() => setAdjusting(null)}
          onDone={(label) => {
            toast.success(t('inv.adjustmentRecorded', { type: label, name: adjusting.name }));
            setAdjusting(null);
            load();
            if (tab === 'history') loadHistory();
          }}
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function ValueCard({
  label,
  value,
  icon: Icon,
  tone = 'default',
}: {
  label: string;
  value: string;
  icon: typeof Boxes;
  tone?: 'default' | 'danger';
}) {
  return (
    <div className="card p-3.5 sm:p-4">
      <div
        className={`w-8 h-8 rounded-lg flex items-center justify-center mb-2 ${
          tone === 'danger' ? 'bg-danger/10 text-danger' : 'bg-stone-100 text-stone-700'
        }`}
      >
        <Icon size={16} />
      </div>
      <div className="text-xs text-ink/50">{label}</div>
      <div className="font-display font-extrabold text-lg sm:text-xl tabular-nums break-words">{value}</div>
    </div>
  );
}

function Section({
  title,
  icon,
  count,
  empty,
  children,
}: {
  title: string;
  icon: React.ReactNode;
  count: number;
  empty: string;
  children: React.ReactNode;
}) {
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-black/5">
        {icon}
        <h2 className="font-display font-bold text-sm">{title}</h2>
        {count > 0 && <span className="text-xs text-ink/50 tabular-nums">({count})</span>}
      </div>
      {count === 0 ? (
        <p className="text-sm text-ink/50 px-4 py-8 text-center">{empty}</p>
      ) : (
        <div className="divide-y divide-black/5">{children}</div>
      )}
    </div>
  );
}

function AttentionRow({
  name,
  detail,
  status,
  onAdjust,
}: {
  name: string;
  detail: string;
  status: React.ReactNode;
  onAdjust: () => void;
}) {
  const t = useT();
  return (
    <div className="flex items-center gap-3 px-3.5 py-3">
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-sm truncate">{name}</div>
        <div className="text-xs text-ink/50 truncate">{detail}</div>
      </div>
      <div className="shrink-0">{status}</div>
      <button onClick={onAdjust} className="btn-icon shrink-0" aria-label={t('inv.adjustNamed', { name })}>
        <Plus size={16} />
      </button>
    </div>
  );
}

function ProductPicker({
  products,
  onClose,
  onPick,
}: {
  products: ProductRow[];
  onClose: () => void;
  onPick: (p: ProductRow) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products.slice(0, 60);
    return products
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.sku ?? '').toLowerCase().includes(q) ||
          (p.barcode ?? '').toLowerCase().includes(q)
      )
      .slice(0, 60);
  }, [products, query]);

  return (
    <div
      className="sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sheet flex flex-col" role="dialog" aria-modal="true" aria-labelledby="pick-product-title">
        <div className="sticky top-0 bg-white px-5 pt-4 pb-3 border-b border-black/5 z-10">
          <div className="flex items-center justify-between mb-3">
            <h2 id="pick-product-title" className="font-display font-bold text-lg">{t('inv.chooseProduct')}</h2>
            <button onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label={t('common.close')}>
              <X size={20} />
            </button>
          </div>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-ink/30 pointer-events-none" size={16} />
            <input
              autoFocus
              className="input pl-9"
              type="search"
              placeholder={t('inv.searchProducts')}
              aria-label={t('inv.searchProducts')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <div className="divide-y divide-black/5">
          {filtered.length === 0 ? (
            <p className="text-sm text-ink/50 px-5 py-10 text-center">{t('inv.noProductMatch')}</p>
          ) : (
            filtered.map((p) => (
              <button
                key={p.id}
                onClick={() => onPick(p)}
                className="w-full text-left px-5 py-3 active:bg-black/[0.02] flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-sm truncate">{p.name}</div>
                  <div className="text-xs text-ink/50">{p.sku || p.barcode || p.category_name || '—'}</div>
                </div>
                <div className="text-xs text-ink/50 shrink-0 tabular-nums">
                  {formatNumber(p.stock_quantity)} {p.unit}
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

const ADJUST_OPTIONS: { type: string; label: TranslationKey; direction: 'in' | 'out' | 'either' }[] = [
  { type: 'restock', label: 'inv.reason.restock', direction: 'in' },
  { type: 'damage', label: 'inv.reason.damage', direction: 'out' },
  { type: 'loss', label: 'inv.reason.loss', direction: 'out' },
  { type: 'return', label: 'inv.reason.return', direction: 'in' },
  { type: 'adjustment', label: 'inv.reason.adjustment', direction: 'either' },
];

function AdjustModal({
  product,
  onClose,
  onDone,
}: {
  product: ProductRow;
  onClose: () => void;
  onDone: (label: string) => void;
}) {
  const t = useT();
  const [type, setType] = useState('restock');
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const option = ADJUST_OPTIONS.find((o) => o.type === type)!;
  const magnitude = Math.abs(Number(qty) || 0);
  const delta = option.direction === 'in' ? magnitude : option.direction === 'out' ? -magnitude : Number(qty) || 0;
  const current = Number(product.stock_quantity) || 0;
  const resulting = Math.max(0, current + delta);
  // Stock never goes below zero: removing more than is on hand empties it.
  const removesTooMuch = delta < 0 && current + delta < 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !Number(qty)) return;
    setSaving(true);
    setError(null);
    try {
      const reasonText = note.trim() ? `${t(option.label)}: ${note.trim()}` : t(option.label);
      const movType = type as 'restock' | 'damage' | 'loss' | 'adjustment' | 'return';
      if (product.id < 0) {
        await adjustOfflineStock(product.id, delta, reasonText, movType);
      } else {
        try {
          const updated = await api.post<any>(
            '/inventory/adjust',
            {
              product_id: product.id,
              type,
              quantity: option.direction === 'either' ? Number(qty) : magnitude,
              note: note.trim() || undefined,
            },
            { timeout: 4000 }
          );
          if (updated?.stock_quantity != null) {
            await db.products.update(product.id, { stock_quantity: Number(updated.stock_quantity) }).catch(() => {});
          }
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          await adjustOfflineStock(product.id, delta, reasonText, movType);
        }
      }
      onDone(t(option.label));
    } catch (err: any) {
      setError(err?.message || t('inv.adjustFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="sheet-backdrop">
      <form
        onSubmit={handleSubmit}
        className="sheet sm:!max-w-sm"
        role="dialog"
        aria-modal="true"
        aria-labelledby="adjust-title"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-black/5">
          <h2 id="adjust-title" className="font-display font-bold text-lg">{t('inv.adjustStock')}</h2>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label={t('common.close')}>
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {error && <div role="alert" className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5">{error}</div>}

          <div>
            <div className="font-semibold text-sm">{product.name}</div>
            <p className="text-sm text-ink/50">
              {t('products.currentlyInStock', { count: formatNumber(product.stock_quantity), unit: product.unit })}
            </p>
          </div>

          <fieldset>
            <legend className="label">{t('inv.reason')}</legend>
            <div className="grid grid-cols-2 gap-1.5" role="radiogroup">
              {ADJUST_OPTIONS.map((o) => (
                <button
                  key={o.type}
                  type="button"
                  role="radio"
                  aria-checked={type === o.type}
                  onClick={() => setType(o.type)}
                  className={`rounded-xl py-2.5 px-2 text-xs font-semibold transition active:scale-95 border ${
                    type === o.type ? 'bg-stone-900 border-stone-900 text-white' : 'bg-white border-stone-200 text-ink/70'
                  }`}
                >
                  {t(o.label)}
                </button>
              ))}
            </div>
          </fieldset>

          <div>
            <label className="label" htmlFor="adjust-qty">
              {option.direction === 'either' ? t('inv.difference') : t('inv.quantity')}
            </label>
            <input
              id="adjust-qty"
              type="number"
              inputMode="decimal"
              autoFocus
              className="input"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
            {Number(qty) !== 0 && qty !== '' && (
              <p className={`text-xs mt-1.5 font-semibold flex items-center gap-1 ${removesTooMuch ? 'text-amber-700' : 'text-ink/60'}`}>
                {delta >= 0 ? <Plus size={12} /> : <Minus size={12} />}
                {removesTooMuch
                  ? t('inv.emptiesStock', { count: formatNumber(current), unit: product.unit })
                  : t('products.newStock', { count: formatNumber(resulting), unit: product.unit })}
              </p>
            )}
          </div>

          <div>
            <label className="label" htmlFor="adjust-note">{t('products.note')}</label>
            <input
              id="adjust-note"
              className="input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('inv.whyChanging')}
              maxLength={200}
            />
          </div>
        </div>

        <div className="border-t border-black/5 p-4 pb-safe">
          <button type="submit" disabled={saving || !Number(qty)} className="btn-primary w-full !py-3.5">
            {saving && <Loader2 size={16} className="animate-spin" />}
            {saving ? t('common.saving') : t('inv.recordAdjustment')}
          </button>
        </div>
      </form>
    </div>
  );
}
