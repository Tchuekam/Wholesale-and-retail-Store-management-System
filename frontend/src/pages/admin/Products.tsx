import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Plus, Pencil, PackagePlus, Search, X, Trash2, Loader2, PackageX, Filter, RotateCcw, FileSpreadsheet, ScanEye, Sparkles,
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../../lib/api';
import {
  getOfflineProducts,
  getOfflineCategories,
  saveOfflineProduct,
  deleteOfflineProduct,
  adjustOfflineStock,
} from '../../lib/offlineData';
import { formatMoney, formatNumber } from '../../lib/format';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import { SkeletonCards } from '../../components/ui/Skeleton';
import { ProductImage } from '../../components/ui/ProductImage';
import { ImageUploader } from '../../components/ImageUploader';
import { ProductCsvModal } from '../../components/ProductCsvModal';
import { ProductDigitalizer } from '../../components/ProductDigitalizer';
import { useT } from '../../lib/i18n';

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
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<number | 'all'>('all');
  const [stockFilter, setStockFilter] = useState<StockFilter>('all');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<ProductRow | 'new' | null>(null);
  const [restocking, setRestocking] = useState<ProductRow | null>(null);
  const [csvOpen, setCsvOpen] = useState(false);
  const [digitizerOpen, setDigitizerOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [p, c] = await Promise.all([
        api.get<ProductRow[]>('/products?include_inactive=1', { timeout: 4000 }),
        api.get<Category[]>('/products/categories/all', { timeout: 4000 }),
      ]);
      setProducts(Array.isArray(p) ? p : []);
      setCategories(Array.isArray(c) ? c : []);
    } catch {
      // Fallback to local Dexie data
      try {
        const [localP, localC] = await Promise.all([
          getOfflineProducts({ includeInactive: true }),
          getOfflineCategories(),
        ]);
        setProducts(localP as any);
        setCategories(localC);
      } catch (err: any) {
        setError(err.message || 'Could not load products');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (!showInactive && !p.active) return false;
      if (categoryFilter !== 'all' && p.category_id !== categoryFilter) return false;
      if (stockFilter === 'low' && !(p.stock_quantity <= p.low_stock_threshold)) return false;
      if (stockFilter === 'out' && p.stock_quantity > 0) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.sku ?? '').toLowerCase().includes(q) ||
        (p.barcode ?? '').toLowerCase().includes(q) ||
        (p.supplier ?? '').toLowerCase().includes(q)
      );
    });
  }, [products, search, categoryFilter, stockFilter, showInactive]);

  const filtersActive = categoryFilter !== 'all' || stockFilter !== 'all' || showInactive || search.trim() !== '';

  async function handleDelete(p: ProductRow) {
    const ok = await confirm({
      title: t('products.removeTitle', { name: p.name }),
      message: t('products.removeBody'),
      confirmLabel: t('common.remove'),
      destructive: true,
    });
    if (!ok) return;
    try {
      try {
        await api.del(`/products/${p.id}`, { timeout: 4000 });
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        await deleteOfflineProduct(p.id);
      }
      toast.success(t('products.removed', { name: p.name }));
      load();
    } catch (err: any) {
      toast.error(err.message || 'Could not remove the product');
    }
  }

  async function handleReactivate(p: ProductRow) {
    try {
      try {
        await api.put(`/products/${p.id}`, { ...p, active: true }, { timeout: 4000 });
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        await saveOfflineProduct({ ...p, active: true });
      }
      toast.success(t('products.restored', { name: p.name }));
      load();
    } catch (err: any) {
      toast.error(err.message || 'Could not restore the product');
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
            className="btn-success !px-3"
            title={t('digitalizer.title')}
          >
            <Sparkles size={15} />
            <span className="hidden sm:inline">{t('vision.modeDigitize')}</span>
          </button>
          <Link to="/admin/vision" className="btn-secondary !px-3" title={t('nav.visualCounter')}>
            <ScanEye size={15} />
            <span className="hidden sm:inline">{t('nav.visualCounter')}</span>
          </Link>
          <button type="button" onClick={() => setCsvOpen(true)} className="btn-secondary !px-3" title={t('csv.title')}>
            <FileSpreadsheet size={15} />
            <span className="hidden sm:inline">CSV</span>
          </button>
          <button onClick={() => setEditing('new')} className="btn-primary shrink-0">
            <Plus size={16} /> {t('products.addProduct')}
          </button>
        </div>
      </div>

      {/* Search + filters */}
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
              aria-label="Clear search"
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
        <div className="card p-8 text-center">
          <div className="font-semibold mb-1">{t('common.retry')}</div>
          <p className="text-sm text-ink/50 mb-4">{error}</p>
          <button onClick={load} className="btn-primary mx-auto">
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
          {/* Phones: cards. A five-column table on a 375px screen is unusable. */}
          <div className="space-y-2 lg:hidden">
            {filtered.map((p) => (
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

          {/* Desktop: dense table. */}
          <div className="card overflow-hidden hidden lg:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-ink/40 text-xs border-b border-black/5">
                  <th className="px-4 py-3 font-semibold">Product</th>
                  <th className="px-4 py-3 font-semibold">Category</th>
                  <th className="px-4 py-3 font-semibold">Supplier</th>
                  <th className="px-4 py-3 font-semibold text-right">Cost</th>
                  <th className="px-4 py-3 font-semibold text-right">Price</th>
                  <th className="px-4 py-3 font-semibold text-right">Stock</th>
                  <th className="px-4 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => (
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
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-ink/60">{p.category_name || '—'}</td>
                    <td className="px-4 py-3 text-ink/60">{p.supplier || '—'}</td>
                    <td className="px-4 py-3 text-right text-ink/60 tabular-nums">{formatMoney(p.cost)}</td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums">{formatMoney(p.price)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      <StockLabel product={p} />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        {p.active ? (
                          <>
                            <button onClick={() => setRestocking(p)} className="btn-ghost !p-2 !min-h-0" title="Restock">
                              <PackagePlus size={16} />
                            </button>
                            <button onClick={() => setEditing(p)} className="btn-ghost !p-2 !min-h-0" title="Edit">
                              <Pencil size={16} />
                            </button>
                            <button
                              onClick={() => handleDelete(p)}
                              className="btn-ghost !p-2 !min-h-0 hover:text-danger"
                              title="Remove"
                            >
                              <Trash2 size={16} />
                            </button>
                          </>
                        ) : (
                          <button onClick={() => handleReactivate(p)} className="btn-ghost !py-1.5 !px-2.5 !min-h-0 text-xs">
                            <RotateCcw size={14} /> Restore
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {editing && (
        <ProductModal
          product={editing === 'new' ? null : editing}
          categories={categories}
          onClose={() => setEditing(null)}
          onSaved={(name, wasNew) => {
            setEditing(null);
            toast.success(wasNew ? `${name} added to the catalog` : `${name} updated`);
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
            toast.success(`${formatNumber(qty)} ${restocking.unit} of ${restocking.name} added`);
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

function StockLabel({ product }: { product: ProductRow }) {
  const qty = Number(product.stock_quantity);
  if (qty <= 0) return <span className="text-danger font-bold">Out</span>;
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
  return (
    <div className={`card p-3.5 ${product.active ? '' : 'opacity-60'}`}>
      <div className="flex items-start gap-3">
        <ProductImage name={product.name} src={product.image_url} className="w-10 h-10 text-sm shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-sm leading-snug">{product.name}</div>
          <div className="text-xs text-ink/40 mt-0.5 truncate">
            {[product.category_name, product.sku, product.barcode].filter(Boolean).join(' · ') || 'No category'}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="font-display font-bold text-royal-600 tabular-nums">{formatMoney(product.price)}</div>
          <div className="text-[11px] text-ink/40 tabular-nums">cost {formatMoney(product.cost)}</div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 mt-3 pt-3 border-t border-black/5">
        <div className="text-sm">
          <StockLabel product={product} />
          {!product.active && <span className="ml-2 text-xs text-ink/40">· removed</span>}
        </div>
        <div className="flex items-center gap-1.5">
          {product.active ? (
            <>
              <button onClick={onRestock} className="btn-icon" aria-label={`Restock ${product.name}`}>
                <PackagePlus size={16} />
              </button>
              <button onClick={onEdit} className="btn-icon" aria-label={`Edit ${product.name}`}>
                <Pencil size={16} />
              </button>
              <button
                onClick={onDelete}
                className="btn-icon text-ink/50 hover:text-danger"
                aria-label={`Remove ${product.name}`}
              >
                <Trash2 size={16} />
              </button>
            </>
          ) : (
            <button onClick={onReactivate} className="btn-ghost !py-2 !px-3 text-xs">
              <RotateCcw size={14} /> Restore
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

  async function addCategory() {
    if (!newCategory.trim()) return;
    setAddingCategory(true);
    try {
      const c = await api.post<Category>('/products/categories', { name: newCategory.trim() });
      onCategoryAdded(c);
      setCategoryId(String(c.id));
      setNewCategory('');
    } catch (err: any) {
      setError(err.message || 'Could not add the category');
    } finally {
      setAddingCategory(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim() || price === '') {
      setError('Name and selling price are required.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        sku: sku.trim() || null,
        barcode: barcode.trim() || null,
        category_id: categoryId ? Number(categoryId) : null,
        price: Number(price),
        cost: Number(cost || 0),
        stock_quantity: Number(stock || 0),
        unit: unit.trim() || 'pcs',
        low_stock_threshold: Number(lowStock || 5),
        supplier: supplier.trim() || null,
        image_url: imageUrl.trim() || null,
      };

      try {
        if (product) await api.put(`/products/${product.id}`, payload, { timeout: 4000 });
        else await api.post('/products', payload, { timeout: 4000 });
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        await saveOfflineProduct({
          ...payload,
          id: product?.id,
          local_id: (product as any)?.local_id,
        });
      }

      onSaved(payload.name, !product);
    } catch (err: any) {
      setError(err.message || 'Could not save the product');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="sheet-backdrop">
      <form onSubmit={handleSubmit} className="sheet">
        <div className="sticky top-0 bg-white flex items-center justify-between px-5 py-4 border-b border-black/5 z-10">
          <h2 className="font-display font-bold text-lg">{product ? 'Edit product' : 'Add product'}</h2>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {error && <div className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5">{error}</div>}

          <div>
            <label className="label">Product name</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>

          <div className="grid grid-cols-1 xs:grid-cols-2 gap-3">
            <div>
              <label className="label">SKU</label>
              <input className="input" value={sku} onChange={(e) => setSku(e.target.value)} placeholder="Optional" />
            </div>
            <div>
              <label className="label">Barcode</label>
              <input
                className="input"
                inputMode="numeric"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder="Optional"
              />
            </div>
          </div>

          <div>
            <label className="label">Category</label>
            <select className="input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <div className="flex gap-2 mt-2">
              <input
                className="input"
                placeholder="Or type a new category"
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
                {addingCategory ? <Loader2 size={14} className="animate-spin" /> : 'Add'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 xs:grid-cols-2 gap-3">
            <div>
              <label className="label">Selling price</label>
              <input
                type="number"
                inputMode="decimal"
                className="input"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            </div>
            <div>
              <label className="label">Cost price</label>
              <input
                type="number"
                inputMode="decimal"
                className="input"
                value={cost}
                onChange={(e) => setCost(e.target.value)}
              />
            </div>
          </div>
          {margin !== null && (
            <p className="text-xs -mt-1.5 text-ink/50">
              Margin: <span className={margin < 0 ? 'text-danger font-semibold' : 'font-semibold'}>{margin.toFixed(0)}%</span>{' '}
              ({formatMoney(Number(price) - Number(cost))} per {unit || 'unit'})
            </p>
          )}

          <div className="grid grid-cols-2 xs:grid-cols-3 gap-3">
            <div>
              <label className="label">Stock</label>
              <input
                type="number"
                inputMode="decimal"
                className="input"
                value={stock}
                onChange={(e) => setStock(e.target.value)}
              />
            </div>
            <div>
              <label className="label">Unit</label>
              <input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="pcs" />
            </div>
            <div>
              <label className="label">Low at</label>
              <input
                type="number"
                inputMode="decimal"
                className="input"
                value={lowStock}
                onChange={(e) => setLowStock(e.target.value)}
              />
            </div>
          </div>
          {product && Number(stock) !== Number(product.stock_quantity) && (
            <p className="text-xs -mt-1.5 text-amber-600">
              Changing stock here is recorded as a manual adjustment in the inventory history.
            </p>
          )}

          <div>
            <label className="label">Supplier</label>
            <input
              className="input"
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
              placeholder="Optional"
            />
          </div>

          <ImageUploader
            value={imageUrl}
            onChange={(url) => setImageUrl(url || '')}
            label="Photo du produit (Fichier local)"
          />
        </div>

        <div className="sticky bottom-0 bg-white border-t border-black/5 p-4 pb-safe">
          <button type="submit" disabled={saving} className="btn-primary w-full !py-3.5">
            {saving && <Loader2 size={16} className="animate-spin" />}
            {saving ? 'Saving…' : 'Save product'}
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
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resulting = Number(product.stock_quantity) + (Number(qty) || 0);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!Number(qty)) return;
    setSaving(true);
    setError(null);
    try {
      try {
        await api.post(`/products/${product.id}/restock`, { quantity: Number(qty), note: note.trim() || undefined });
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        await adjustOfflineStock(product.id, Number(qty), note.trim() || 'Restock delivery');
      }
      onDone(Number(qty));
    } catch (err: any) {
      setError(err.message || 'Could not record the delivery');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="sheet-backdrop">
      <form onSubmit={handleSubmit} className="sheet sm:!max-w-sm">
        <div className="flex items-center justify-between px-5 py-4 border-b border-black/5">
          <h2 className="font-display font-bold text-lg truncate pr-2">Restock</h2>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {error && <div className="text-sm text-danger bg-danger/10 rounded-xl px-3 py-2.5">{error}</div>}
          <div>
            <div className="font-semibold text-sm">{product.name}</div>
            <p className="text-sm text-ink/50">
              Currently {formatNumber(product.stock_quantity)} {product.unit} in stock.
            </p>
          </div>
          <div>
            <label className="label">Quantity received</label>
            <input
              type="number"
              inputMode="decimal"
              autoFocus
              className="input"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
            {Number(qty) > 0 && (
              <p className="text-xs text-royal-600 mt-1.5 font-semibold">
                New stock: {formatNumber(resulting)} {product.unit}
              </p>
            )}
          </div>
          <div>
            <label className="label">Note</label>
            <input
              className="input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. supplier delivery"
            />
          </div>
        </div>

        <div className="border-t border-black/5 p-4 pb-safe">
          <button type="submit" disabled={saving || !Number(qty)} className="btn-primary w-full !py-3.5">
            {saving && <Loader2 size={16} className="animate-spin" />}
            {saving ? 'Saving…' : 'Add stock'}
          </button>
        </div>
      </form>
    </div>
  );
}
