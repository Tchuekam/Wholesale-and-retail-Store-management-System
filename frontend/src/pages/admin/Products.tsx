import React, { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Plus, Pencil, PackagePlus, Search, X, Trash2, Loader2, PackageX, Filter, RotateCcw, FileSpreadsheet, ScanEye, ScanLine, WifiOff,
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../../lib/api';
import { db } from '../../db/dexie';
import {
  getOfflineProducts,
  getOfflineCategories,
  saveOfflineCategory,
  saveOfflineProduct,
  deleteOfflineProduct,
  adjustOfflineStock,
  cacheOnlineProducts,
  cacheOnlineCategories,
} from '../../lib/offlineData';
import { formatMoney, formatNumber } from '../../lib/format';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import { SkeletonCards } from '../../components/ui/Skeleton';
import { ProductImage } from '../../components/ui/ProductImage';
import { ShowMoreFooter, useIncrementalList } from '../../components/ui/IncrementalList';
import { ImageUploader } from '../../components/ImageUploader';
import { ProductCsvModal } from '../../components/ProductCsvModal';
import { ProductDigitalizer } from '../../components/ProductDigitalizer';
import { useT, type Translate } from '../../lib/i18n';
import { useLiveRefresh } from '../../lib/liveSync';

export interface ProductRow {
  id: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  category_id: number | null;
  category_name: string | null;
  price: number;
  cost: number;
  stock_quantity: number;
  unit: string;
  low_stock_threshold: number;
  supplier: string | null;
  image_url: string | null;
  active: boolean;
}

interface Category {
  id: number;
  name: string;
  product_count?: string;
}

type StockFilter = 'all' | 'low' | 'out';

export default function Products() {
  const confirm = useConfirm();
  const toast = useToast();
  const t = useT();
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<number | 'all'>('all');
  const [stockFilter, setStockFilter] = useState<StockFilter>('all');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<ProductRow | 'new' | null>(null);
  const [restocking, setRestocking] = useState<ProductRow | null>(null);
  const [csvOpen, setCsvOpen] = useState(false);
  const [digitizerOpen, setDigitizerOpen] = useState(false);

  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    if (opts?.quiet !== true) setLoading(true);
    setError(null);
    try {
      const [p, c] = await Promise.all([
        api.get<ProductRow[]>('/products?include_inactive=1', { timeout: 4000 }),
        api.get<Category[]>('/products/categories/all', { timeout: 4000 }),
      ]);
      const serverProducts = Array.isArray(p) ? p : [];
      const serverCategories = Array.isArray(c) ? c : [];
      // Cache into Dexie while preserving unsynced offline items
      await Promise.all([
        cacheOnlineProducts(serverProducts as any).catch(() => {}),
        cacheOnlineCategories(serverCategories).catch(() => {}),
      ]);
      // Merge unsynced negative-ID local rows so newly offline-created items remain visible before sync completes
      const [localNegP, localNegC] = await Promise.all([
        db.products.filter((item) => item.id < 0).toArray().catch(() => []),
        db.categories.filter((item) => item.id < 0).toArray().catch(() => []),
      ]);
      const serverCatNames = new Set(serverCategories.map((cat) => cat.name.trim().toLowerCase()));
      const extraCats = localNegC.filter((cat) => !serverCatNames.has(cat.name.trim().toLowerCase()));
      setProducts([...(localNegP as any), ...serverProducts]);
      setCategories([...serverCategories, ...extraCats].sort((a, b) => a.name.localeCompare(b.name)));
      setOffline(false);
    } catch (apiErr) {
      // The device's own copy stands in only when the store computer is out of
      // reach; a refused or failed request is shown as an error.
      if (!shouldFallBackOffline(apiErr)) {
        setError((apiErr as any)?.message || t('products.loadFailed'));
        return;
      }
      try {
        const [localP, localC] = await Promise.all([
          getOfflineProducts({ includeInactive: true }),
          getOfflineCategories(),
        ]);
        setProducts(localP as any);
        setCategories(localC);
        setOffline(true);
      } catch (err: any) {
        setError(err?.message || t('products.loadFailed'));
      }
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  useLiveRefresh(['catalog', 'inventory'], () => load({ quiet: true }));

  const deferredSearch = useDeferredValue(search);

  // Pre-build lowercase search text once per catalog load so filtering 10,000+
  // products stays fast on every keystroke.
  const searchIndex = useMemo(
    () =>
      products.map((p) => ({
        product: p,
        haystack: `${p.name} ${p.sku ?? ''} ${p.barcode ?? ''} ${p.supplier ?? ''}`.toLowerCase(),
      })),
    [products]
  );

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const out: ProductRow[] = [];
    for (const entry of searchIndex) {
      const p = entry.product;
      if (!showInactive && !p.active) continue;
      if (categoryFilter !== 'all' && p.category_id !== categoryFilter) continue;
      if (stockFilter === 'low' && !(p.stock_quantity <= p.low_stock_threshold)) continue;
      if (stockFilter === 'out' && p.stock_quantity > 0) continue;
      if (q && !entry.haystack.includes(q)) continue;
      out.push(p);
    }
    return out;
  }, [searchIndex, deferredSearch, categoryFilter, stockFilter, showInactive]);

  const filtersActive = categoryFilter !== 'all' || stockFilter !== 'all' || showInactive || search.trim() !== '';

  // Both layouts below draw from the same page of rows.
  const rows = useIncrementalList(
    filtered,
    100,
    `${deferredSearch.trim().toLowerCase()}|${categoryFilter}|${stockFilter}|${showInactive}`
  );

  async function handleDelete(p: ProductRow) {
    const ok = await confirm({
      title: t('products.removeTitle', { name: p.name }),
      message: t('products.removeBody'),
      confirmLabel: t('common.remove'),
      destructive: true,
    });
    if (!ok) return;
    try {
      if (p.id < 0) {
        await deleteOfflineProduct(p.id);
      } else {
        try {
          await api.del(`/products/${p.id}`, { timeout: 4000 });
          await db.products.update(p.id, { active: false, updated_at: new Date().toISOString() }).catch(() => {});
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          await deleteOfflineProduct(p.id);
        }
      }
      toast.success(t('products.removed', { name: p.name }));
      load();
    } catch (err: any) {
      toast.error(err?.message || t('products.removeFailed'));
    }
  }

  async function handleReactivate(p: ProductRow) {
    try {
      if (p.id < 0) {
        await saveOfflineProduct({ ...p, active: true });
      } else {
        try {
          await api.put(`/products/${p.id}`, { ...p, active: true }, { timeout: 4000 });
          await db.products.update(p.id, { active: true, updated_at: new Date().toISOString() }).catch(() => {});
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          await saveOfflineProduct({ ...p, active: true });
        }
      }
      toast.success(t('products.restored', { name: p.name }));
      load();
    } catch (err: any) {
      toast.error(err?.message || t('products.restoreFailed'));
    }
  }

  return (
    <div className="space-y-3 max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display font-extrabold text-xl sm:text-2xl">{t('products.title')}</h1>
          <p className="text-xs text-ink/40 mt-0.5">
            {t('products.activeCount', { shown: filtered.length, total: products.filter((p) => p.active).length })}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={() => setDigitizerOpen(true)}
            className="btn-secondary !px-3"
            title={t('digitalizer.title')}
            aria-label={t('digitalizer.title')}
          >
            <ScanLine size={15} />
            <span className="hidden sm:inline">{t('vision.modeDigitize')}</span>
          </button>
          <Link
            to="/admin/vision"
            className="btn-secondary !px-3"
            title={t('nav.visualCounter')}
            aria-label={t('nav.visualCounter')}
          >
            <ScanEye size={15} />
            <span className="hidden sm:inline">{t('nav.visualCounter')}</span>
          </Link>
          <button
            type="button"
            onClick={() => setCsvOpen(true)}
            className="btn-secondary !px-3"
            title={t('csv.title')}
            aria-label={t('csv.title')}
          >
            <FileSpreadsheet size={15} />
            <span className="hidden sm:inline">CSV</span>
          </button>
          <button onClick={() => setEditing('new')} className="btn-primary shrink-0">
            <Plus size={16} /> {t('products.addProduct')}
          </button>
        </div>
      </div>

      {offline && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200/70 flex items-center gap-2 text-xs text-amber-900 font-medium">
          <WifiOff size={14} className="shrink-0 text-amber-600" />
          <span className="flex-1">{t('products.offlineNotice')}</span>
          <button onClick={() => load()} className="shrink-0 font-bold underline">
            {t('common.retry')}
          </button>
        </div>
      )}

      <div className="space-y-2">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-ink/30 pointer-events-none" size={16} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('products.searchPlaceholder')}
            className="input pl-9 pr-9"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute right-1 top-1/2 -translate-y-1/2 p-2.5 text-ink/40"
              aria-label={t('common.clearSearch')}
            >
              <X size={16} />
            </button>
          )}
        </div>

        <div className="flex gap-1.5 overflow-x-auto scrollbar-none -mx-1 px-1 pb-0.5">
          <button
            onClick={() => setStockFilter(stockFilter === 'low' ? 'all' : 'low')}
            className={stockFilter === 'low' ? 'chip-on' : 'chip-off'}
          >
            {t('products.lowStock')}
          </button>
          <button
            onClick={() => setStockFilter(stockFilter === 'out' ? 'all' : 'out')}
            className={stockFilter === 'out' ? 'chip-on' : 'chip-off'}
          >
            {t('products.outOfStock')}
          </button>
          <button
            onClick={() => setShowInactive((v) => !v)}
            className={showInactive ? 'chip-on' : 'chip-off'}
          >
            {t('products.showRemoved')}
          </button>
          <span className="w-px bg-black/10 shrink-0 my-1.5" />
          <button
            onClick={() => setCategoryFilter('all')}
            className={categoryFilter === 'all' ? 'chip-on' : 'chip-off'}
          >
            {t('products.allCategories')}
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              onClick={() => setCategoryFilter(categoryFilter === c.id ? 'all' : c.id)}
              className={categoryFilter === c.id ? 'chip-on' : 'chip-off'}
            >
              {c.name}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <SkeletonCards rows={6} />
      ) : error ? (
        <div className="card p-8 text-center" role="alert">
          <div className="font-semibold mb-1">{t('products.loadFailed')}</div>
          <p className="text-sm text-ink/50 mb-4">{error}</p>
          <button onClick={() => load()} className="btn-primary mx-auto">
            {t('common.retry')}
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="card p-10 text-center flex flex-col items-center gap-2">
          <PackageX size={28} className="text-ink/20" />
          <div className="font-semibold text-sm">{filtersActive ? t('products.noMatchTitle') : t('products.emptyTitle')}</div>
          <p className="text-sm text-ink/40 max-w-xs">
            {filtersActive
              ? t('products.noMatchBody')
              : t('products.emptyBody')}
          </p>
          {filtersActive ? (
            <button
              onClick={() => {
                setSearch('');
                setCategoryFilter('all');
                setStockFilter('all');
                setShowInactive(false);
              }}
              className="btn-ghost mt-2"
            >
              <Filter size={14} /> {t('common.clearFilters')}
            </button>
          ) : (
            <button onClick={() => setEditing('new')} className="btn-primary mt-2">
              <Plus size={16} /> {t('products.addProduct')}
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Phones and tablets: cards. A seven-column table does not fit. */}
          <div className="space-y-2 lg:hidden">
            {rows.visible.map((p) => (
              <ProductCard
                key={p.id}
                product={p}
                onEdit={() => setEditing(p)}
                onRestock={() => setRestocking(p)}
                onDelete={() => handleDelete(p)}
                onReactivate={() => handleReactivate(p)}
              />
            ))}
          </div>

          {/* Desktop: dense table. Between 1024 and 1280 px there is no room for
              separate category and supplier columns, so they sit under the
              product's name; the card scrolls sideways rather than clip a
              column if a name is still too long. */}
          <div className="card overflow-x-auto hidden lg:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-ink/40 text-xs border-b border-black/5">
                  <th scope="col" className="px-4 py-3 font-semibold">{t('products.colProduct')}</th>
                  <th scope="col" className="px-4 py-3 font-semibold hidden xl:table-cell">{t('products.category')}</th>
                  <th scope="col" className="px-4 py-3 font-semibold hidden xl:table-cell">{t('products.supplier')}</th>
                  <th scope="col" className="px-4 py-3 font-semibold text-right">{t('products.colCost')}</th>
                  <th scope="col" className="px-4 py-3 font-semibold text-right">{t('products.colPrice')}</th>
                  <th scope="col" className="px-4 py-3 font-semibold text-right">{t('products.stock')}</th>
                  <th scope="col" className="px-4 py-3 font-semibold text-right">
                    <span className="sr-only">{t('products.colActions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.visible.map((p) => (
                  <tr
                    key={p.id}
                    className={`border-b border-black/5 last:border-0 hover:bg-black/[0.015] ${
                      p.active ? '' : 'opacity-50'
                    }`}
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <ProductImage name={p.name} src={p.image_url} className="w-8 h-8 text-[11px] shrink-0" />
                        <div className="min-w-0">
                          <div className="font-semibold">{p.name}</div>
                          <div className="text-xs text-ink/40">
                            {[p.sku, p.barcode].filter(Boolean).join(' · ') || '—'}
                          </div>
                          {(p.category_name || p.supplier) && (
                            <div className="xl:hidden text-xs text-ink/60">
                              {[p.category_name, p.supplier].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-ink/60 hidden xl:table-cell">{p.category_name || '—'}</td>
                    <td className="px-4 py-3 text-ink/60 hidden xl:table-cell">{p.supplier || '—'}</td>
                    <td className="px-4 py-3 text-right text-ink/60 tabular-nums whitespace-nowrap">{formatMoney(p.cost)}</td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums whitespace-nowrap">{formatMoney(p.price)}</td>
                    <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                      <StockLabel product={p} t={t} />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        {p.active ? (
                          <>
                            <button
                              onClick={() => setRestocking(p)}
                              className="btn-ghost !p-2 !min-h-0"
                              title={t('products.restock')}
                              aria-label={t('products.restockNamed', { name: p.name })}
                            >
                              <PackagePlus size={16} />
                            </button>
                            <button
                              onClick={() => setEditing(p)}
                              className="btn-ghost !p-2 !min-h-0"
                              title={t('common.edit')}
                              aria-label={t('products.editNamed', { name: p.name })}
                            >
                              <Pencil size={16} />
                            </button>
                            <button
                              onClick={() => handleDelete(p)}
                              className="btn-ghost !p-2 !min-h-0 hover:text-danger"
                              title={t('common.remove')}
                              aria-label={t('products.removeNamed', { name: p.name })}
                            >
                              <Trash2 size={16} />
                            </button>
                          </>
                        ) : (
                          <button onClick={() => handleReactivate(p)} className="btn-ghost !py-1.5 !px-2.5 !min-h-0 text-xs">
                            <RotateCcw size={14} /> {t('common.restore')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.hasMore && (
            <ShowMoreFooter shown={rows.visible.length} total={rows.total} onShowMore={rows.showMore} endRef={rows.endRef} />
          )}
        </>
      )}

      {editing && (
        <ProductModal
          product={editing === 'new' ? null : editing}
          categories={categories}
          onClose={() => setEditing(null)}
          onSaved={(name, wasNew) => {
            setEditing(null);
            toast.success(wasNew ? t('products.added', { name }) : t('products.updated', { name }));
            load();
          }}
          onCategoryAdded={(c) => setCategories((prev) => (prev.some((x) => x.id === c.id) ? prev : [...prev, c]))}
        />
      )}

      {restocking && (
        <RestockModal
          product={restocking}
          onClose={() => setRestocking(null)}
          onDone={(qty) => {
            toast.success(t('products.restocked', { count: formatNumber(qty), unit: restocking.unit, name: restocking.name }));
            setRestocking(null);
            load();
          }}
        />
      )}
      {csvOpen && (
        <ProductCsvModal
          products={products}
          onClose={() => setCsvOpen(false)}
          onImported={load}
        />
      )}
      {digitizerOpen && (
        <ProductDigitalizer
          onClose={() => setDigitizerOpen(false)}
          onSaved={() => {
            load();
          }}
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function StockLabel({ product, t }: { product: ProductRow; t: Translate }) {
  const qty = Number(product.stock_quantity);
  if (qty <= 0) return <span className="text-danger font-bold">{t('products.outShort')}</span>;
  if (qty <= Number(product.low_stock_threshold)) {
    return (
      <span className="text-amber-600 font-semibold">
        {formatNumber(qty)} {product.unit}
      </span>
    );
  }
  return (
    <span>
      {formatNumber(qty)} {product.unit}
    </span>
  );
}

function ProductCard({
  product,
  onEdit,
  onRestock,
  onDelete,
  onReactivate,
}: {
  product: ProductRow;
  onEdit: () => void;
  onRestock: () => void;
  onDelete: () => void;
  onReactivate: () => void;
}) {
  const t = useT();
  return (
    <div className={`card p-3.5 ${product.active ? '' : 'opacity-60'}`}>
      <div className="flex items-start gap-3">
        <ProductImage name={product.name} src={product.image_url} className="w-10 h-10 text-sm shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-sm leading-snug">{product.name}</div>
          <div className="text-xs text-ink/40 mt-0.5 truncate">
            {[product.category_name, product.sku, product.barcode].filter(Boolean).join(' · ') || t('products.noCategory')}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="font-display font-bold text-ink-900 tabular-nums">{formatMoney(product.price)}</div>
          <div className="text-[11px] text-ink/40 tabular-nums">{t('products.costShort', { amount: formatMoney(product.cost) })}</div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 mt-3 pt-3 border-t border-black/5">
        <div className="text-sm">
          <StockLabel product={product} t={t} />
          {!product.active && <span className="ml-2 text-xs text-ink/40">· {t('products.removedTag')}</span>}
        </div>
        <div className="flex items-center gap-1.5">
          {product.active ? (
            <>
              <button onClick={onRestock} className="btn-icon" aria-label={t('products.restockNamed', { name: product.name })}>
                <PackagePlus size={16} />
              </button>
              <button onClick={onEdit} className="btn-icon" aria-label={t('products.editNamed', { name: product.name })}>
                <Pencil size={16} />
              </button>
              <button
                onClick={onDelete}
                className="btn-icon text-ink/50 hover:text-danger"
                aria-label={t('products.removeNamed', { name: product.name })}
              >
                <Trash2 size={16} />
              </button>
            </>
          ) : (
            <button onClick={onReactivate} className="btn-ghost !py-2 !px-3 text-xs">
              <RotateCcw size={14} /> {t('common.restore')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function ProductModal({
  product,
  categories,
  onClose,
  onSaved,
  onCategoryAdded,
}: {
  product: ProductRow | null;
  categories: Category[];
  onClose: () => void;
  onSaved: (name: string, wasNew: boolean) => void;
  onCategoryAdded: (c: Category) => void;
}) {
  const t = useT();
  const [name, setName] = useState(product?.name ?? '');
  const [sku, setSku] = useState(product?.sku ?? '');
  const [barcode, setBarcode] = useState(product?.barcode ?? '');
  const [categoryId, setCategoryId] = useState(product?.category_id ? String(product.category_id) : '');
  const [price, setPrice] = useState(product?.price != null ? String(product.price) : '');
  const [cost, setCost] = useState(product?.cost != null ? String(product.cost) : '');
  const [stock, setStock] = useState(product?.stock_quantity != null ? String(product.stock_quantity) : '0');
  const [unit, setUnit] = useState(product?.unit ?? 'pcs');
  const [lowStock, setLowStock] = useState(
    product?.low_stock_threshold != null ? String(product.low_stock_threshold) : '5'
  );
  const [supplier, setSupplier] = useState(product?.supplier ?? '');
  const [imageUrl, setImageUrl] = useState(product?.image_url ?? '');
  const [newCategory, setNewCategory] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const margin = Number(price) > 0 && Number(cost) > 0 ? ((Number(price) - Number(cost)) / Number(price)) * 100 : null;

  async function createCategoryByName(rawName: string): Promise<Category> {
    const trimmed = rawName.trim();
    try {
      const c = await api.post<Category>('/products/categories', { name: trimmed }, { timeout: 4000 });
      await db.categories.put({ id: Number(c.id), name: c.name }).catch(() => {});
      return c;
    } catch (err) {
      if (!shouldFallBackOffline(err)) throw err;
      return saveOfflineCategory(trimmed);
    }
  }

  async function addCategory() {
    if (!newCategory.trim()) return;
    setError(null);
    setAddingCategory(true);
    try {
      const c = await createCategoryByName(newCategory);
      onCategoryAdded(c);
      setCategoryId(String(c.id));
      setNewCategory('');
    } catch (err: any) {
      setError(err?.message || t('products.categoryAddFailed'));
    } finally {
      setAddingCategory(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim() || price === '') {
      setError(t('products.nameAndPriceRequired'));
      return;
    }
    const numbers = [price, cost || '0', stock || '0', lowStock || '0'].map(Number);
    if (numbers.some((n) => !Number.isFinite(n) || n < 0)) {
      setError(t('products.invalidNumbers'));
      return;
    }
    setSaving(true);
    try {
      // If the user typed a new category name without clicking "Add" first, save and select it automatically.
      let effectiveCatId: number | null = categoryId ? Number(categoryId) : null;
      let effectiveCatName: string | null =
        effectiveCatId != null ? categories.find((c) => c.id === effectiveCatId)?.name ?? null : null;

      if (newCategory.trim()) {
        const createdCat = await createCategoryByName(newCategory);
        onCategoryAdded(createdCat);
        effectiveCatId = createdCat.id;
        effectiveCatName = createdCat.name;
        setCategoryId(String(createdCat.id));
        setNewCategory('');
      }

      const stockChanged = !product || Number(stock || 0) !== Number(product.stock_quantity);
      const payload = {
        name: name.trim(),
        sku: sku.trim() || null,
        barcode: barcode.trim() || null,
        category_id: effectiveCatId,
        category_name: effectiveCatName,
        price: Number(price),
        cost: Number(cost || 0),
        stock_quantity: Number(stock || 0),
        unit: unit.trim() || 'pcs',
        low_stock_threshold: Number(lowStock || 5),
        supplier: supplier.trim() || null,
        image_url: imageUrl.trim() || null,
      };

      if (product && product.id < 0) {
        // Locally-created unsynced product — update Dexie + outbox directly
        await saveOfflineProduct({
          ...payload,
          stock_quantity: stockChanged ? payload.stock_quantity : undefined,
          id: product.id,
          local_id: (product as any)?.local_id,
        });
      } else {
        try {
          // Omit stock_quantity on online metadata edits when the admin did not
          // change stock so concurrent POS sales on other tills are never clobbered.
          let onlinePayload: Record<string, any> = payload;
          if (product && !stockChanged) {
            const { stock_quantity: _omitStock, ...metaOnly } = payload;
            onlinePayload = metaOnly;
          }
          const saved = product
            ? await api.put<any>(`/products/${product.id}`, onlinePayload, { timeout: 4000 })
            : await api.post<any>('/products', payload, { timeout: 4000 });
          if (saved?.id) {
            await db.products
              .put({
                id: Number(saved.id),
                local_id: saved.local_id || (product as any)?.local_id || `srv-${saved.id}`,
                name: saved.name ?? payload.name,
                sku: saved.sku ?? null,
                barcode: saved.barcode ?? null,
                category_id: saved.category_id != null ? Number(saved.category_id) : effectiveCatId,
                category_name: saved.category_name ?? effectiveCatName,
                price: Number(saved.price ?? payload.price),
                min_price: Number(saved.min_price ?? saved.price ?? payload.price),
                cost: Number(saved.cost ?? payload.cost),
                stock_quantity: Number(saved.stock_quantity ?? payload.stock_quantity),
                unit: saved.unit || payload.unit,
                low_stock_threshold: Number(saved.low_stock_threshold ?? payload.low_stock_threshold),
                supplier: saved.supplier ?? null,
                image_url: saved.image_url ?? null,
                active: saved.active !== false,
                updated_at: saved.updated_at || new Date().toISOString(),
              })
              .catch(() => {});
          }
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          await saveOfflineProduct({
            ...payload,
            stock_quantity: stockChanged ? payload.stock_quantity : undefined,
            id: product?.id,
            local_id: (product as any)?.local_id,
          });
        }
      }

      onSaved(payload.name, !product);
    } catch (err: any) {
      setError(err?.message || t('products.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="sheet-backdrop">
      <form onSubmit={handleSubmit} className="sheet" role="dialog" aria-modal="true" aria-labelledby="product-form-title" noValidate>
        <div className="sticky top-0 bg-white flex items-center justify-between px-5 py-4 border-b border-black/5 z-10">
          <h2 id="product-form-title" className="font-display font-bold text-lg">
            {product ? t('products.editProduct') : t('products.addProduct')}
          </h2>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label={t('common.close')}>
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {error && <div role="alert" className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5">{error}</div>}

          <div>
            <label className="label" htmlFor="product-name">{t('products.name')}</label>
            <input id="product-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={200} />
          </div>

          <div className="grid grid-cols-1 xs:grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="product-sku">{t('products.sku')}</label>
              <input
                id="product-sku"
                className="input"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                placeholder={t('common.optional')}
              />
            </div>
            <div>
              <label className="label" htmlFor="product-barcode">{t('products.barcode')}</label>
              <input
                id="product-barcode"
                className="input"
                inputMode="numeric"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder={t('common.optional')}
              />
            </div>
          </div>

          <div>
            <label className="label" htmlFor="product-category">{t('products.category')}</label>
            <select id="product-category" className="input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">{t('products.noCategory')}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <div className="flex gap-2 mt-2">
              <input
                className="input"
                placeholder={t('products.newCategory')}
                aria-label={t('products.newCategory')}
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addCategory();
                  }
                }}
              />
              <button
                type="button"
                onClick={addCategory}
                disabled={!newCategory.trim() || addingCategory}
                className="btn-ghost shrink-0"
              >
                {addingCategory ? <Loader2 size={14} className="animate-spin" /> : t('common.add')}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 xs:grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="product-price">{t('products.sellPrice')}</label>
              <input
                id="product-price"
                type="number"
                inputMode="decimal"
                min={0}
                className="input"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor="product-cost">{t('products.costPrice')}</label>
              <input
                id="product-cost"
                type="number"
                inputMode="decimal"
                min={0}
                className="input"
                value={cost}
                onChange={(e) => setCost(e.target.value)}
              />
            </div>
          </div>
          {margin !== null && (
            <p className={`text-xs -mt-1.5 ${margin < 0 ? 'text-danger font-semibold' : 'text-ink/50'}`}>
              {t('products.marginNote', {
                percent: margin.toFixed(0),
                amount: formatMoney(Number(price) - Number(cost)),
                unit: unit.trim() || 'pcs',
              })}
            </p>
          )}

          <div className="grid grid-cols-2 xs:grid-cols-3 gap-3">
            <div>
              <label className="label" htmlFor="product-stock">{t('products.stock')}</label>
              <input
                id="product-stock"
                type="number"
                inputMode="decimal"
                min={0}
                className="input"
                value={stock}
                onChange={(e) => setStock(e.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor="product-unit">{t('products.unit')}</label>
              <input id="product-unit" className="input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="pcs" maxLength={20} />
            </div>
            <div>
              <label className="label" htmlFor="product-low">{t('products.lowAt')}</label>
              <input
                id="product-low"
                type="number"
                inputMode="decimal"
                min={0}
                className="input"
                value={lowStock}
                onChange={(e) => setLowStock(e.target.value)}
              />
            </div>
          </div>
          {product && Number(stock) !== Number(product.stock_quantity) && (
            <p className="text-xs -mt-1.5 text-amber-700">{t('products.stockEditNote')}</p>
          )}

          <div>
            <label className="label" htmlFor="product-supplier">{t('products.supplier')}</label>
            <input
              id="product-supplier"
              className="input"
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
              placeholder={t('common.optional')}
            />
          </div>

          <ImageUploader
            value={imageUrl}
            onChange={(url) => setImageUrl(url || '')}
          />
        </div>

        <div className="sticky bottom-0 bg-white border-t border-black/5 p-4 pb-safe">
          <button type="submit" disabled={saving} className="btn-primary w-full !py-3.5">
            {saving && <Loader2 size={16} className="animate-spin" />}
            {saving ? t('common.saving') : t('products.saveProduct')}
          </button>
        </div>
      </form>
    </div>
  );
}

function RestockModal({
  product,
  onClose,
  onDone,
}: {
  product: ProductRow;
  onClose: () => void;
  onDone: (quantity: number) => void;
}) {
  const t = useT();
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resulting = Number(product.stock_quantity) + (Number(qty) || 0);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!(Number(qty) > 0)) return;
    setSaving(true);
    setError(null);
    try {
      const qtyNum = Number(qty);
      const cleanNote = note.trim() || t('products.restockDefaultNote');
      if (product.id < 0) {
        await adjustOfflineStock(product.id, qtyNum, cleanNote, 'restock');
      } else {
        try {
          const updated = await api.post<any>(
            `/products/${product.id}/restock`,
            { quantity: qtyNum, note: note.trim() || undefined },
            { timeout: 4000 }
          );
          if (updated?.stock_quantity != null) {
            await db.products.update(product.id, { stock_quantity: Number(updated.stock_quantity) }).catch(() => {});
          }
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          await adjustOfflineStock(product.id, qtyNum, cleanNote, 'restock');
        }
      }
      onDone(qtyNum);
    } catch (err: any) {
      setError(err?.message || t('products.restockFailed'));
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
        aria-labelledby="restock-title"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-black/5">
          <h2 id="restock-title" className="font-display font-bold text-lg truncate pr-2">{t('products.restock')}</h2>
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
          <div>
            <label className="label" htmlFor="restock-qty">{t('products.quantityReceived')}</label>
            <input
              id="restock-qty"
              type="number"
              inputMode="decimal"
              min={0}
              autoFocus
              className="input"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
            {Number(qty) > 0 && (
              <p className="text-xs text-ink-900 mt-1.5 font-semibold">
                {t('products.newStock', { count: formatNumber(resulting), unit: product.unit })}
              </p>
            )}
          </div>
          <div>
            <label className="label" htmlFor="restock-note">{t('products.note')}</label>
            <input
              id="restock-note"
              className="input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('products.notePlaceholder')}
              maxLength={200}
            />
          </div>
        </div>

        <div className="border-t border-black/5 p-4 pb-safe">
          <button type="submit" disabled={saving || !(Number(qty) > 0)} className="btn-primary w-full !py-3.5">
            {saving && <Loader2 size={16} className="animate-spin" />}
            {saving ? t('common.saving') : t('products.addStock')}
          </button>
        </div>
      </form>
    </div>
  );
}
