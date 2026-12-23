import React, { useEffect, useMemo, useState } from 'react';
import { X, Plus, Minus, Trash2, Save, Loader2, PackagePlus, AlertCircle } from 'lucide-react';
import { api, shouldFallBackOffline } from '../lib/api';
import { getOfflineProducts, saveOfflineProforma, getOfflineProformaDetail } from '../lib/offlineData';
import { useAuth } from '../lib/auth';
import { formatMoney, paymentLabel } from '../lib/format';
import { useT } from '../lib/i18n';
import { useToast } from './ui/Toast';

export interface EditableLine {
  uid: string;
  product_id: number | null;
  product_name: string;
  category_name: string | null;
  quantity: number;
  unit_price: number;
  cost_price?: number;
}

export interface ReceiptEditorInitial {
  id?: number;
  reference?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  payment_method?: string;
  amount_paid?: number;
  payment_reference?: string | null;
  discount?: number;
  valid_until?: string | null;
  note?: string | null;
  edit_reason?: string | null;
  items: {
    product_id?: number | null;
    product_name: string;
    category_name?: string | null;
    quantity: number | string;
    unit_price: number | string;
    cost_price?: number | string;
  }[];
}

interface CatalogOption {
  id: number;
  name: string;
  price: number;
  cost?: number;
  category_name?: string | null;
  stock_quantity?: number;
  unit?: string;
}

const PAYMENT_METHODS = ['cash', 'momo', 'om', 'card', 'credit', 'other'] as const;

export function ReceiptEditorModal({
  mode,
  isNew = false,
  initial,
  onClose,
  onSaved,
}: {
  mode: 'sale' | 'proforma';
  isNew?: boolean;
  initial: ReceiptEditorInitial;
  onClose: () => void;
  onSaved: (updated: any) => void;
}) {
  const t = useT();
  const toast = useToast();
  const { user } = useAuth();

  const [catalog, setCatalog] = useState<CatalogOption[]>([]);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [lines, setLines] = useState<EditableLine[]>(() =>
    (initial.items || []).map((it, idx) => ({
      uid: `line-${idx}-${Date.now()}`,
      product_id: it.product_id ? Number(it.product_id) : null,
      product_name: String(it.product_name || ''),
      category_name: it.category_name || null,
      quantity: Math.max(0.01, Number(it.quantity) || 1),
      unit_price: Math.max(0, Number(it.unit_price) || 0),
      cost_price: it.cost_price !== undefined ? Number(it.cost_price) || 0 : undefined,
    }))
  );
  const [customerName, setCustomerName] = useState(initial.customer_name || '');
  const [customerPhone, setCustomerPhone] = useState(initial.customer_phone || '');
  const [discountInput, setDiscountInput] = useState(String(Number(initial.discount) || 0));
  const [paymentMethod, setPaymentMethod] = useState(initial.payment_method || 'cash');
  const [amountPaidInput, setAmountPaidInput] = useState(
    initial.amount_paid !== undefined && initial.amount_paid !== null ? String(Number(initial.amount_paid)) : ''
  );
  const [paymentRef, setPaymentRef] = useState(initial.payment_reference || '');
  const [editReason, setEditReason] = useState(initial.edit_reason || '');
  const [validUntil, setValidUntil] = useState(() => {
    if (initial.valid_until) return String(initial.valid_until).slice(0, 10);
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  });
  const [note, setNote] = useState(initial.note || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<CatalogOption[]>('/products', { timeout: 4000, noRetry: true })
      .then((res) => setCatalog(Array.isArray(res) ? res : []))
      .catch(async () => {
        try {
          const local = await getOfflineProducts();
          setCatalog(local as any);
        } catch {
          setCatalog([]);
        }
      });
  }, []);

  const previousTotal = useMemo(() => {
    const sub = (initial.items || []).reduce(
      (s, i) => s + Math.max(0, Number(i.quantity) || 0) * Math.max(0, Number(i.unit_price) || 0),
      0
    );
    return Math.max(0, Math.round((sub - Math.min(Number(initial.discount) || 0, sub)) * 100) / 100);
  }, [initial]);

  const subtotal = useMemo(
    () => Math.round(lines.reduce((s, l) => s + Math.max(0, l.quantity) * Math.max(0, l.unit_price), 0) * 100) / 100,
    [lines]
  );
  const discount = Math.min(Math.max(0, Number(discountInput) || 0), subtotal);
  const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);

  const filteredCatalog = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase();
    const out: CatalogOption[] = [];
    for (const p of catalog) {
      if (q && !p.name.toLowerCase().includes(q)) continue;
      out.push(p);
      if (out.length >= 50) break;
    }
    return out;
  }, [catalog, catalogQuery]);

  function addCatalogProduct(prodIdStr: string) {
    setCatalogQuery('');
    setCatalogOpen(false);
    const prod = catalog.find((p) => String(p.id) === prodIdStr);
    if (!prod) return;
    setLines((prev) => {
      const existing = prev.find((l) => l.product_id === prod.id);
      if (existing) {
        return prev.map((l) => (l.uid === existing.uid ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [
        ...prev,
        {
          uid: `line-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          product_id: prod.id,
          product_name: prod.name,
          category_name: prod.category_name || null,
          quantity: 1,
          unit_price: Number(prod.price) || 0,
          cost_price: prod.cost !== undefined ? Number(prod.cost) || 0 : undefined,
        },
      ];
    });
  }

  function addCustomLine() {
    setLines((prev) => [
      ...prev,
      {
        uid: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        product_id: null,
        product_name: '',
        category_name: null,
        quantity: 1,
        unit_price: 0,
      },
    ]);
  }

  function updateLine(uid: string, patch: Partial<EditableLine>) {
    setLines((prev) => prev.map((l) => (l.uid === uid ? { ...l, ...patch } : l)));
  }

  function removeLine(uid: string) {
    setLines((prev) => prev.filter((l) => l.uid !== uid));
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const validLines = lines
      .map((l) => ({
        product_id: l.product_id,
        product_name: l.product_name.trim(),
        category_name: l.category_name,
        quantity: Number(l.quantity) || 0,
        unit_price: Math.max(0, Number(l.unit_price) || 0),
        cost_price: l.cost_price,
      }))
      .filter((l) => l.product_name && l.quantity > 0);

    if (validLines.length === 0) {
      setError(t('sales.atLeastOneItem'));
      return;
    }

    setSaving(true);
    try {
      let updated: any;
      if (mode === 'sale' && initial.id) {
        const parsedPaid = amountPaidInput.trim() === '' ? total : Math.max(0, Number(amountPaidInput) || 0);
        updated = await api.put(
          `/reports/sales/${initial.id}`,
          {
            items: validLines,
            discount,
            payment_method: paymentMethod,
            amount_paid: parsedPaid,
            payment_reference: paymentRef.trim() || null,
            customer_name: customerName.trim() || null,
            customer_phone: customerPhone.trim() || null,
            edit_reason: editReason.trim() || null,
          },
          { timeout: 15_000, noRetry: true }
        );
        toast.success(t('sales.savedSuccess'));
      } else if (isNew || !initial.id) {
        const proformaPayload = {
          items: validLines.map((l) => ({
            ...l,
            subtotal: Math.round(l.quantity * l.unit_price * 100) / 100,
          })),
          discount,
          customer_name: customerName.trim() || null,
          customer_phone: customerPhone.trim() || null,
          valid_until: validUntil ? `${validUntil}T23:59:59.000Z` : undefined,
          note: note.trim() || null,
        };
        try {
          updated = await api.post('/proformas', proformaPayload, { timeout: 8_000, noRetry: true });
        } catch (err) {
          if (!shouldFallBackOffline(err)) throw err;
          const saved = await saveOfflineProforma({
            ...proformaPayload,
            seller_id: user?.id ?? 0,
            seller_name: user?.name || 'Staff',
          });
          updated = (await getOfflineProformaDetail(saved.id)) || saved;
        }
        toast.success(t('proforma.savedSuccess'));
      } else {
        const proformaPayload = {
          items: validLines.map((l) => ({
            ...l,
            subtotal: Math.round(l.quantity * l.unit_price * 100) / 100,
          })),
          discount,
          customer_name: customerName.trim() || null,
          customer_phone: customerPhone.trim() || null,
          valid_until: validUntil ? `${validUntil}T23:59:59.000Z` : undefined,
          note: note.trim() || null,
        };
        if (initial.id < 0) {
          const saved = await saveOfflineProforma({
            id: initial.id,
            ...proformaPayload,
          });
          updated = (await getOfflineProformaDetail(saved.id)) || saved;
        } else {
          try {
            updated = await api.put(`/proformas/${initial.id}`, proformaPayload, { timeout: 8_000, noRetry: true });
          } catch (err) {
            if (!shouldFallBackOffline(err)) throw err;
            const saved = await saveOfflineProforma({
              id: initial.id,
              ...proformaPayload,
            });
            updated = (await getOfflineProformaDetail(saved.id)) || saved;
          }
        }
        toast.success(t('proforma.savedSuccess'));
      }
      onSaved(updated);
    } catch (err: any) {
      setError(err?.message || t('sales.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const title =
    mode === 'sale'
      ? t('sales.editTitle')
      : isNew
        ? t('proforma.createTitle')
        : t('proforma.editTitle');

  return (
    <div
      className="sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <form
        onSubmit={handleSave}
        className="sheet max-w-xl w-full flex flex-col max-h-[92dvh]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="receipt-editor-title"
      >
        {/* Header */}
        <div className="sticky top-0 bg-white dark:bg-stone-900 flex items-center justify-between px-5 py-4 border-b border-black/5 dark:border-stone-800 z-10 shrink-0">
          <div className="min-w-0">
            <h2 id="receipt-editor-title" className="font-display font-bold text-base sm:text-lg truncate">
              {title}
            </h2>
            {initial.reference && (
              <p className="text-xs font-mono text-ink/50 truncate">{initial.reference}</p>
            )}
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="p-1.5 -mr-1.5 text-ink/40 shrink-0"
            aria-label={t('common.close')}
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {mode === 'sale' && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span>{t('sales.stockReconcileHint')}</span>
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          {/* Customer fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="label">{t('sales.customer')}</label>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder={t('sales.customer')}
                maxLength={120}
                className="input !py-2 text-xs"
              />
            </div>
            <div>
              <label className="label">{t('customers.phone')}</label>
              <input
                type="text"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder={t('customers.phone')}
                maxLength={40}
                className="input !py-2 text-xs"
              />
            </div>
          </div>

          {/* Add item controls */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="label !mb-0">{t('sales.items')}</span>
              <button
                type="button"
                onClick={addCustomLine}
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 dark:text-indigo-300 hover:underline"
              >
                <Plus size={13} /> {t('sales.addCustomLine')}
              </button>
            </div>
            {catalog.length > 0 && (
              <div className="relative">
                <div className="flex items-center gap-2">
                  <PackagePlus size={15} className="text-stone-400 shrink-0" />
                  <input
                    type="text"
                    value={catalogQuery}
                    onFocus={() => setCatalogOpen(true)}
                    onBlur={() => setTimeout(() => setCatalogOpen(false), 150)}
                    onChange={(e) => {
                      setCatalogQuery(e.target.value);
                      setCatalogOpen(true);
                    }}
                    placeholder={t('sales.pickProduct')}
                    aria-label={t('sales.addCatalogItem')}
                    className="input !py-2 text-xs flex-1"
                    autoComplete="off"
                  />
                </div>
                {catalogOpen && filteredCatalog.length > 0 && (
                  <div className="absolute left-6 right-0 mt-1 max-h-48 overflow-y-auto rounded-xl border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 shadow-lg z-20 divide-y divide-stone-100 dark:divide-stone-800">
                    {filteredCatalog.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          addCatalogProduct(String(p.id));
                        }}
                        className="w-full text-left px-3 py-2 text-xs hover:bg-royal-50 dark:hover:bg-stone-800 flex items-center justify-between gap-2"
                      >
                        <span className="font-medium truncate">{p.name}</span>
                        <span className="text-stone-500 shrink-0 tabular-nums">
                          {formatMoney(p.price)} · {p.stock_quantity ?? 0} {p.unit || 'pcs'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Editable line items */}
            <div className="space-y-2">
              {lines.map((line) => {
                const lineSub = Math.round(Math.max(0, line.quantity) * Math.max(0, line.unit_price) * 100) / 100;
                return (
                  <div
                    key={line.uid}
                    className="inset-well p-3 space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={line.product_name}
                        onChange={(e) => updateLine(line.uid, { product_name: e.target.value })}
                        placeholder={t('sales.itemNamePlaceholder')}
                        maxLength={200}
                        className="input !py-1.5 text-xs font-semibold flex-1 min-w-0"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => removeLine(line.uid)}
                        aria-label={t('common.remove')}
                        className="p-1.5 text-stone-400 hover:text-rose-600 transition shrink-0"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>

                    <div className="grid grid-cols-12 gap-2 items-center">
                      <div className="col-span-5">
                        <div className="text-[10px] text-stone-400 mb-0.5">{t('sales.qty')}</div>
                        <div className="inline-flex items-center gap-1 bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 rounded-xl p-0.5 w-full">
                          <button
                            type="button"
                            onClick={() => updateLine(line.uid, { quantity: Math.max(0.5, Number((line.quantity - 1).toFixed(2))) })}
                            className="w-6 h-6 rounded-lg flex items-center justify-center hover:bg-stone-100 dark:hover:bg-stone-800 shrink-0"
                            aria-label="Decrease quantity"
                          >
                            <Minus size={12} />
                          </button>
                          <input
                            type="number"
                            step="any"
                            min={0.01}
                            value={line.quantity}
                            onChange={(e) => updateLine(line.uid, { quantity: Math.max(0, Number(e.target.value) || 0) })}
                            className="w-full text-center text-xs font-bold tabular-nums bg-transparent outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => updateLine(line.uid, { quantity: Number((line.quantity + 1).toFixed(2)) })}
                            className="w-6 h-6 rounded-lg flex items-center justify-center hover:bg-stone-100 dark:hover:bg-stone-800 shrink-0"
                            aria-label="Increase quantity"
                          >
                            <Plus size={12} />
                          </button>
                        </div>
                      </div>

                      <div className="col-span-4">
                        <div className="text-[10px] text-stone-400 mb-0.5">{t('sales.unitPrice')}</div>
                        <input
                          type="number"
                          step="any"
                          min={0}
                          value={line.unit_price}
                          onChange={(e) => updateLine(line.uid, { unit_price: Math.max(0, Number(e.target.value) || 0) })}
                          className="input !py-1.5 text-xs tabular-nums"
                        />
                      </div>

                      <div className="col-span-3 text-right">
                        <div className="text-[10px] text-stone-400 mb-0.5">{t('pos.subtotal')}</div>
                        <div className="text-xs font-bold tabular-nums">{formatMoney(lineSub)}</div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Discount & Mode-specific fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="label">{t('pos.discount')}</label>
              <input
                type="number"
                step="any"
                min={0}
                value={discountInput}
                onChange={(e) => setDiscountInput(e.target.value)}
                className="input !py-2 text-xs tabular-nums"
              />
            </div>

            {mode === 'sale' ? (
              <div>
                <label className="label">{t('sales.payment')}</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="input !py-2 text-xs"
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {paymentLabel(m, t)}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="label">{t('proforma.validUntil')}</label>
                <input
                  type="date"
                  value={validUntil}
                  onChange={(e) => setValidUntil(e.target.value)}
                  className="input !py-2 text-xs"
                />
              </div>
            )}
          </div>

          {mode === 'sale' ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="label">{t('sales.amountPaid')}</label>
                  <input
                    type="number"
                    step="any"
                    min={0}
                    value={amountPaidInput}
                    onChange={(e) => setAmountPaidInput(e.target.value)}
                    placeholder={String(total)}
                    className="input !py-2 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="label">{t('sales.paymentRef')}</label>
                  <input
                    type="text"
                    value={paymentRef}
                    onChange={(e) => setPaymentRef(e.target.value)}
                    placeholder={t('sales.paymentRefPlaceholder')}
                    maxLength={120}
                    className="input !py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="label">{t('sales.editReason')}</label>
                <input
                  type="text"
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder={t('sales.editReasonPlaceholder')}
                  maxLength={240}
                  className="input !py-2 text-xs"
                />
              </div>
            </>
          ) : (
            <div>
              <label className="label">{t('proforma.note')}</label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t('proforma.notePlaceholder')}
                maxLength={400}
                className="input !py-2 text-xs"
              />
            </div>
          )}

          {/* Live Totals Summary */}
          <div className="inset-well p-3.5 space-y-1 text-xs">
            <div className="flex justify-between text-ink/60">
              <span>{t('pos.subtotal')}</span>
              <span className="tabular-nums">{formatMoney(subtotal)}</span>
            </div>
            {discount > 0 && (
              <div className="flex justify-between text-ink/60">
                <span>{t('pos.discount')}</span>
                <span className="tabular-nums">− {formatMoney(discount)}</span>
              </div>
            )}
            {!isNew && Math.abs(total - previousTotal) >= 0.01 && (
              <div className="flex justify-between text-stone-400">
                <span>{t('sales.previousTotal')}</span>
                <span className="tabular-nums line-through">{formatMoney(previousTotal)}</span>
              </div>
            )}
            <div className="flex justify-between font-display font-extrabold text-base pt-1 border-t border-black/5 dark:border-stone-700">
              <span>{isNew ? t('pos.total') : t('sales.newTotal')}</span>
              <span className="tabular-nums">{formatMoney(total)}</span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="sticky bottom-0 bg-white dark:bg-stone-900 border-t border-black/5 dark:border-stone-800 p-4 pb-safe flex items-center gap-2 shrink-0">
          <button type="button" disabled={saving} onClick={onClose} className="btn-secondary flex-1 !py-3 text-sm">
            {t('common.cancel')}
          </button>
          <button type="submit" disabled={saving || lines.length === 0} className="btn-primary flex-1 !py-3 text-sm">
            {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
            <span>{t('sales.saveChanges')}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
