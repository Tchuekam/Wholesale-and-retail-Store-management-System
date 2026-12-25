import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Search, Plus, Minus, Trash2, ShoppingCart, X, PackageX, ScanLine,
  Percent, CircleAlert, Loader2, Camera, Pencil, ArrowUp, ArrowDown, ChevronRight, Check, FileText, QrCode, PackagePlus,
} from 'lucide-react';
import {
  db, getJsonMeta, setJsonMeta, getDeviceId, nextReceiptNumber, nextProformaNumber, META,
  type Product, type PaymentMethod,
} from '../../db/dexie';
import { formatMoney, uuid } from '../../lib/format';
import { useAuth } from '../../lib/auth';
import { useT } from '../../lib/i18n';
import { runSync, refreshPendingCount } from '../../lib/sync';
import { api, shouldFallBackOffline } from '../../lib/api';
import { saveOfflineProforma } from '../../lib/offlineData';
import { ReceiptModal } from '../../components/Receipt';
import { ReceiptEditorModal } from '../../components/ReceiptEditorModal';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { SkeletonTiles } from '../../components/ui/Skeleton';
import { ProductTile } from './ProductTile';
import { ShowMoreFooter, useIncrementalList } from '../../components/ui/IncrementalList';
import { EmptyState } from '../../components/ui/Surface';
import { BarcodeScanner, scannerSupported } from '../../components/BarcodeScanner';
import { ProductDigitalizer } from '../../components/ProductDigitalizer';
import { proformaValidUntil, type ReceiptData } from '../../lib/receipt';
import { MoMoQRCode } from '../../components/MoMoQRCode';
import { trackEvent } from '../../lib/telemetry';

interface CartLine {
  product_id: number;
  product_name: string;
  category_name: string | null;
  /** What this line actually sells for. A seller may have moved it off the shelf price. */
  unit_price: number;
  /** Shelf price captured when the line was added — the baseline an override is measured against. */
  list_price: number;
  /** Hard floor from the catalog. A seller may price above it, never under. */
  min_price: number;
  cost_price: number;
  quantity: number;
  unit: string;
  max_stock: number;
}

/** Which line is being repriced, and whether the last entry had to be snapped up. */
interface PriceEdit {
  product_id: number;
  value: string;
  clamped: boolean;
}

/** The cart that survives a reload — lines plus whoever the basket is being built for. */
interface CartDraft {
  lines: CartLine[];
  customer_name?: string;
  customer_phone?: string;
}

const PAYMENT_ORDER: PaymentMethod[] = ['cash', 'momo', 'om', 'card', 'other'];

/**
 * Bounds on what the till will accept for a customer. The server caps these too;
 * this keeps the queued sale, the printed receipt and the sync payload the same
 * size the database will store, so nothing is silently truncated after the fact.
 */
/** Tiles drawn per page of the product grid; more are added as the seller scrolls. */
const GRID_PAGE_SIZE = 60;
const CUSTOMER_NAME_MAX = 60;
const CUSTOMER_PHONE_MAX = 25;

/** Collapse the whitespace a phone keyboard leaves behind, and keep it in bounds. */
function cleanCustomerField(value: string, max: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * A floor above the shelf price would make an ordinary sale impossible, so a
 * mis-keyed catalog value is capped at the shelf price rather than allowed to
 * block the till.
 */
function priceFloor(shelfPrice: number, minPrice: unknown): number {
  if (minPrice === null || minPrice === undefined || minPrice === '') return shelfPrice;
  const floor = Number(minPrice);
  if (!Number.isFinite(floor) || floor < 0) return shelfPrice;
  return Math.min(floor, shelfPrice);
}

export default function POS() {
  const { user, store } = useAuth();
  const confirm = useConfirm();
  const t = useT();

  // The catalog lives in IndexedDB; `undefined` means Dexie has not answered yet.
  const allProducts = useLiveQuery(() => db.products.toArray(), []);
  const categories = useLiveQuery(() => db.categories.toArray(), []) ?? [];

  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<number | 'all'>('all');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cartRestored, setCartRestored] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [payment, setPayment] = useState<PaymentMethod>('cash');
  const [amountPaid, setAmountPaid] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [discountInput, setDiscountInput] = useState('');
  const [showDiscount, setShowDiscount] = useState(false);
  const [checkingOut, setCheckingOut] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [editingSavedProforma, setEditingSavedProforma] = useState<any | null>(null);
  const [scanning, setScanning] = useState(false);
  const [digitizing, setDigitizing] = useState(false);
  const [priceEdit, setPriceEdit] = useState<PriceEdit | null>(null);
  const [qtyDrafts, setQtyDrafts] = useState<Record<number, string>>({});
  const [maxDiscountPercent, setMaxDiscountPercent] = useState(user?.max_discount_percent ?? 0);
  const [qrModal, setQrModal] = useState<'momo' | 'om' | 'card' | null>(null);

  const checkoutLockRef = useRef(false);
  const quoteLockRef = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const list = allProducts ?? [];

  // Live stock lookup so cart stock caps stay current if catalog syncs mid-basket.
  const productById = useMemo(() => {
    const map = new Map<number, Product>();
    for (const p of list) if (p) map.set(p.id, p);
    return map;
  }, [list]);

  // The permitted discount can be changed by an admin at any time; the value
  // refreshed by sync wins ONLY when it belongs to the currently signed-in user.
  useEffect(() => {
    const fallbackCap = Number(user?.max_discount_percent) || 0;
    setMaxDiscountPercent(fallbackCap);
    getJsonMeta<{ user_id?: number | null; max_discount_percent: number }>(META.permissions).then((perms) => {
      if (perms && perms.user_id != null && user?.id != null && Number(perms.user_id) === Number(user.id)) {
        setMaxDiscountPercent(Number(perms.max_discount_percent) || 0);
      } else {
        setMaxDiscountPercent(fallbackCap);
      }
    });
  }, [allProducts, user?.id, user?.max_discount_percent]);

  // Restore a cart left behind by a crash, a reload, or a phone that killed the
  // tab in the background. Losing a half-scanned basket at a busy till is worse
  // than any other failure in this app.
  useEffect(() => {
    let cancelled = false;
    getJsonMeta<CartDraft | CartLine[]>(META.cart).then((saved) => {
      if (!cancelled) {
        // Drafts written before the customer fields existed are a bare array of
        // lines. Read both shapes so an upgrade mid-shift keeps the basket.
        const draft: CartDraft = Array.isArray(saved) ? { lines: saved } : (saved ?? { lines: [] });
        // A cart written before per-line pricing existed carries neither a
        // baseline nor a floor. Treating the saved price as both keeps the floor
        // unbreachable rather than defaulting it to zero.
        if (draft.lines?.length) {
          setCart(
            draft.lines.map((l) => ({
              ...l,
              list_price: Number.isFinite(Number(l.list_price)) ? Number(l.list_price) : Number(l.unit_price),
              min_price: Number.isFinite(Number(l.min_price)) ? Number(l.min_price) : Number(l.unit_price),
            }))
          );
          // The customer typed at the counter is part of the basket. Restoring
          // the lines but not the name would have the seller ask for it twice.
          if (draft.customer_name) setCustomerName(draft.customer_name);
          if (draft.customer_phone) setCustomerPhone(draft.customer_phone);
        }
        setCartRestored(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!cartRestored) return;
    if (cart.length) {
      setJsonMeta(META.cart, {
        lines: cart,
        customer_name: customerName || undefined,
        customer_phone: customerPhone || undefined,
      } satisfies CartDraft);
    } else {
      db.meta.delete(META.cart);
    }
  }, [cart, customerName, customerPhone, cartRestored]);

  // A line can vanish while its price editor is open — removed, or stepped down
  // to zero. Dropping the id stops the editor reappearing if the same product is
  // scanned again later.
  useEffect(() => {
    if (priceEdit && !cart.some((l) => l.product_id === priceEdit.product_id)) setPriceEdit(null);
  }, [cart, priceEdit]);

  const flash = useCallback((message: string) => {
    setNotice(message);
    setTimeout(() => setNotice((current) => (current === message ? null : current)), 2200);
  }, []);

  // Consume items handed off from the Visual Counter ("Send to POS Cart") once
  // the persisted cart and catalog are loaded, merging safely into the active cart.
  useEffect(() => {
    if (!cartRestored || list.length === 0) return;
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem('magida_vision_cart_handoff');
      if (!raw) return;
      sessionStorage.removeItem('magida_vision_cart_handoff');
    } catch {
      return;
    }
    try {
      const incoming = JSON.parse(raw) as Array<{ product_id: number; quantity: number }>;
      if (!Array.isArray(incoming) || incoming.length === 0) return;
      let addedUnits = 0;
      setCart((prev) => {
        const next = [...(prev || [])];
        for (const entry of incoming) {
          const prod = list.find((p) => p && p.id === Number(entry.product_id) && p.active);
          if (!prod || prod.stock_quantity <= 0) continue;
          const reqQty = Math.max(1, Math.round(Number(entry.quantity) || 1));
          const existingIdx = next.findIndex((l) => l && l.product_id === prod.id);
          if (existingIdx >= 0) {
            const cur = next[existingIdx];
            const newQty = Math.min(Number(prod.stock_quantity), cur.quantity + reqQty);
            addedUnits += Math.max(0, newQty - cur.quantity);
            next[existingIdx] = { ...cur, quantity: newQty, max_stock: Number(prod.stock_quantity) };
          } else {
            const qty = Math.min(Number(prod.stock_quantity), reqQty);
            addedUnits += qty;
            const shelf = Number(prod.price) || 0;
            next.push({
              product_id: prod.id,
              product_name: prod.name,
              category_name: prod.category_name,
              unit_price: shelf,
              list_price: shelf,
              min_price: priceFloor(shelf, prod.min_price),
              cost_price: Number(prod.cost) || 0,
              quantity: qty,
              unit: prod.unit,
              max_stock: Number(prod.stock_quantity),
            });
          }
        }
        return next;
      });
      if (addedUnits > 0) {
        flash(t('vision.sentToPos', { count: addedUnits }));
      }
    } catch {
      // ignore malformed handoff payload
    }
  }, [cartRestored, list, flash, t]);

  // Lower-cased once per catalog change rather than three times per product on
  // every keystroke. Fields are joined with a newline, which a search box can
  // never contain, so a query still has to fall inside a single field.
  const searchable = useMemo(
    () =>
      (list || [])
        .filter((p) => p && p.active)
        .map((p) => ({ product: p, text: `${p.name || ''}\n${p.sku ?? ''}\n${p.barcode ?? ''}`.toLowerCase() })),
    [list]
  );

  const matchingProducts = useCallback(
    (query: string, limit = Infinity) => {
      const q = query.trim().toLowerCase();
      const out: Product[] = [];
      for (const entry of searchable) {
        if (activeCategory !== 'all' && entry.product.category_id !== activeCategory) continue;
        if (q && !entry.text.includes(q)) continue;
        out.push(entry.product);
        if (out.length >= limit) break;
      }
      return out;
    },
    [searchable, activeCategory]
  );

  // Typing stays responsive on slow phones: the grid catches up with the query
  // in the background instead of blocking each keystroke.
  const deferredSearch = useDeferredValue(search);
  const filtered = useMemo(() => matchingProducts(deferredSearch), [matchingProducts, deferredSearch]);

  const grid = useIncrementalList(filtered, GRID_PAGE_SIZE, `${deferredSearch.trim().toLowerCase()}|${activeCategory}`);

  const subtotal = (cart || []).reduce((s, l) => s + (l ? l.unit_price * l.quantity : 0), 0);
  const itemCount = (cart || []).reduce((s, l) => s + (l ? l.quantity : 0), 0);

  const maxDiscountValue = (subtotal * maxDiscountPercent) / 100;
  const requestedDiscount = Math.max(0, Number(discountInput) || 0);
  const discount = Math.min(requestedDiscount, maxDiscountValue, subtotal);
  const discountCapped = requestedDiscount > discount + 0.001;
  const total = Math.max(0, subtotal - discount);

  // Sanitised only where the value is committed — cleaning on every keystroke
  // would swallow the space between a first and a last name as it is typed.
  const buyerName = cleanCustomerField(customerName, CUSTOMER_NAME_MAX);
  const buyerPhone = cleanCustomerField(customerPhone, CUSTOMER_PHONE_MAX);

  const paid = payment === 'cash' ? Number(amountPaid || total) : total;
  const change = Math.max(0, paid - total);
  const shortPaid = payment === 'cash' && amountPaid !== '' && Number(amountPaid) < total;

  const addToCart = useCallback((p: Product) => {
    if (!p) return;
    if (p.stock_quantity <= 0) {
      flash(t('pos.outOfStockToast', { name: p.name }));
      return;
    }
    setCart((prev) => {
      const existing = (prev || []).find((l) => l && l.product_id === p.id);
      if (existing) {
        if (existing.quantity >= p.stock_quantity) {
          flash(t('pos.onlyLeft', { count: p.stock_quantity, unit: p.unit, name: p.name }));
          return prev;
        }
        // Only the quantity moves — re-scanning an item must not silently undo a
        // price the seller has already agreed with the customer.
        return (prev || []).map((l) => (l && l.product_id === p.id ? { ...l, quantity: l.quantity + 1 } : l));
      }
      const shelf = Number(p.price) || 0;
      return [
        ...(prev || []),
        {
          product_id: p.id,
          product_name: p.name,
          category_name: p.category_name,
          unit_price: shelf,
          list_price: shelf,
          min_price: priceFloor(shelf, p.min_price),
          cost_price: Number(p.cost) || 0,
          quantity: 1,
          unit: p.unit,
          max_stock: Number(p.stock_quantity),
        },
      ];
    });
  }, [flash, t]);

  // Units per product in the cart, for the tile badges.
  const cartQuantities = useMemo(() => {
    const map = new Map<number, number>();
    for (const line of cart || []) if (line) map.set(line.product_id, line.quantity);
    return map;
  }, [cart]);

  function liveMaxStock(line: CartLine): number {
    const fresh = productById.get(line.product_id);
    return fresh ? Number(fresh.stock_quantity) : Number(line.max_stock);
  }

  function changeQty(productId: number, delta: number) {
    setQtyDrafts((prev) => {
      if (!(productId in prev)) return prev;
      const next = { ...prev };
      delete next[productId];
      return next;
    });
    setCart((prev) =>
      (prev || [])
        .map((l) => {
          if (!l || l.product_id !== productId) return l;
          const cap = liveMaxStock(l);
          const nextQty = Math.round(Math.min(cap, Math.max(0, l.quantity + delta)) * 100) / 100;
          return { ...l, max_stock: cap, quantity: nextQty };
        })
        .filter((l) => l && l.quantity > 0)
    );
  }

  function setQtyDraft(productId: number, value: string) {
    setQtyDrafts((prev) => ({ ...prev, [productId]: value }));
    const trimmed = value.trim();
    if (trimmed === '' || trimmed.endsWith('.')) return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    setCart((prev) =>
      (prev || []).map((l) => {
        if (!l || l.product_id !== productId) return l;
        const cap = liveMaxStock(l);
        const clamped = Math.round(Math.min(cap, parsed) * 100) / 100;
        return { ...l, max_stock: cap, quantity: clamped };
      })
    );
  }

  function commitQtyDraft(productId: number) {
    const raw = qtyDrafts[productId];
    setQtyDrafts((prev) => {
      if (!(productId in prev)) return prev;
      const next = { ...prev };
      delete next[productId];
      return next;
    });
    if (raw === undefined) return;
    const trimmed = raw.trim();
    if (trimmed === '') return; // Keep existing quantity instead of deleting line on accidental Backspace
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    if (parsed <= 0) {
      removeLine(productId);
      return;
    }
    setCart((prev) =>
      (prev || []).map((l) => {
        if (!l || l.product_id !== productId) return l;
        const cap = liveMaxStock(l);
        const clamped = Math.round(Math.min(cap, parsed) * 100) / 100;
        return { ...l, max_stock: cap, quantity: Math.max(0.01, clamped) };
      })
    );
  }

  function removeLine(productId: number) {
    setQtyDrafts((prev) => {
      if (!(productId in prev)) return prev;
      const next = { ...prev };
      delete next[productId];
      return next;
    });
    setCart((prev) => (prev || []).filter((l) => l && l.product_id !== productId));
  }

  /** Apply any open price editor value synchronously before checkout/quote so an
   *  uncommitted typed override is never silently dropped. */
  function resolveCommittedCart(): { lines: CartLine[]; clamped: boolean } {
    if (!priceEdit) return { lines: cart, clamped: false };
    const target = cart.find((l) => l.product_id === priceEdit.product_id);
    if (!target) {
      setPriceEdit(null);
      return { lines: cart, clamped: false };
    }
    const raw = priceEdit.value.trim();
    const parsed = raw === '' ? Number.NaN : Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setPriceEdit(null);
      return { lines: cart, clamped: false };
    }
    if (parsed < target.min_price - 0.001) {
      const updated = cart.map((l) =>
        l.product_id === target.product_id ? { ...l, unit_price: target.min_price } : l
      );
      setCart(updated);
      setPriceEdit({ product_id: target.product_id, value: String(target.min_price), clamped: true });
      return { lines: updated, clamped: true };
    }
    const updated = cart.map((l) => (l.product_id === target.product_id ? { ...l, unit_price: parsed } : l));
    setCart(updated);
    setPriceEdit(null);
    return { lines: updated, clamped: false };
  }

  /* ---- Per-line price override ----
     A seller may negotiate a line up or down, but `min_price` is the margin the
     shop cannot survive going under, so it is enforced here rather than trusted
     to the person at the keypad. */

  function openPriceEditor(line: CartLine) {
    setPriceEdit((current) =>
      current?.product_id === line.product_id
        ? null
        : { product_id: line.product_id, value: String(line.unit_price), clamped: false }
    );
  }

  function applyLinePrice(productId: number, price: number) {
    setCart((prev) => prev.map((l) => (l.product_id === productId ? { ...l, unit_price: price } : l)));
  }

  /**
   * A value under the floor is snapped up to it and the editor stays open with
   * the reason on screen — a seller must never walk away believing a price they
   * typed was accepted.
   */
  function commitPrice(line: CartLine) {
    const raw = (priceEdit?.value ?? '').trim();
    if (raw === '') {
      setPriceEdit(null);
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setPriceEdit(null);
      return;
    }
    if (parsed < line.min_price - 0.001) {
      applyLinePrice(line.product_id, line.min_price);
      setPriceEdit({ product_id: line.product_id, value: String(line.min_price), clamped: true });
      return;
    }
    applyLinePrice(line.product_id, parsed);
    setPriceEdit(null);
  }

  function resetPrice(line: CartLine) {
    applyLinePrice(line.product_id, line.list_price);
    setPriceEdit(null);
  }

  async function clearCart() {
    if (cart.length === 0) return;
    const ok = await confirm({
      title: t('pos.clearCartTitle'),
      message: t('pos.clearCartBody', { count: itemCount, amount: formatMoney(total) }),
      confirmLabel: t('pos.clearCartConfirm'),
      destructive: true,
    });
    if (!ok) return;
    setCart([]);
    setDiscountInput('');
    setAmountPaid('');
    setCustomerName('');
    setCustomerPhone('');
    setCartOpen(false);
  }

  /**
   * A barcode scanner types the code and presses Enter. Match on the exact
   * barcode first, then fall back to a unique text match so a partly-typed name
   * still works.
   */
  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return;
    const q = search.trim().toLowerCase();
    if (!q) return;

    const byCode = list.find(
      (p) => p.active && ((p.barcode ?? '').toLowerCase() === q || (p.sku ?? '').toLowerCase() === q)
    );
    if (byCode) {
      addToCart(byCode);
      setSearch('');
      return;
    }
    // The grid can lag a keystroke behind a fast scanner, so match on the query
    // exactly as typed.
    const textMatches = matchingProducts(q, 2);
    if (textMatches.length === 1) {
      addToCart(textMatches[0]);
      setSearch('');
      return;
    }
    // Several matches is not "no match": the grid is showing them.
    flash(t(textMatches.length === 0 ? 'pos.noProductMatches' : 'pos.severalProductsMatch', { query: search.trim() }));
  }

  /**
   * A camera scan behaves exactly like a hardware scanner: match the code, add
   * the product, stay open for the next item.
   */
  const handleScan = useCallback(
    (code: string) => {
      const normalised = code.trim().toLowerCase();
      const match = list.find(
        (p) => p.active && ((p.barcode ?? '').toLowerCase() === normalised || (p.sku ?? '').toLowerCase() === normalised)
      );
      if (match) {
        addToCart(match);
        flash(t('pos.added', { name: match.name }));
      } else {
        flash(t('pos.noBarcodeMatch', { code }));
      }
      return true; // keep the camera running for the next item
    },
    [list, flash, t, addToCart]
  );

  /**
   * Issue a quote for the basket as it stands.
   *
   * Nothing is sold: no queue entry, no stock movement, no receipt number, and
   * the cart is left exactly as it is so the customer can come back and the
   * seller can take payment on the same basket.
   */
  async function handleProforma() {
    if (cart.length === 0 || quoting || checkingOut || quoteLockRef.current || checkoutLockRef.current) return;
    const { lines: activeCart, clamped } = resolveCommittedCart();
    if (clamped) return;
    quoteLockRef.current = true;
    setQuoting(true);
    try {
      const createdAt = new Date().toISOString();
      const quoteNumber = await nextProformaNumber();
      const validUntil = proformaValidUntil(createdAt);
      const quoteItems = activeCart.map((l) => ({
        product_id: l.product_id,
        product_name: l.product_name,
        category_name: l.category_name,
        quantity: l.quantity,
        unit_price: l.unit_price,
        subtotal: Math.round(l.unit_price * l.quantity * 100) / 100,
      }));
      const quoteSubtotal = quoteItems.reduce((s, i) => s + i.subtotal, 0);
      const quoteMaxDisc = (quoteSubtotal * maxDiscountPercent) / 100;
      const quoteDiscount = Math.min(requestedDiscount, quoteMaxDisc, quoteSubtotal);
      const quoteTotal = Math.max(0, quoteSubtotal - quoteDiscount);

      // Save to server when reachable, or persist locally in Dexie + outbox offline
      // so the proforma can always be reopened, edited, or converted later.
      let savedServerProforma: any = null;
      const proformaLocalId = uuid();
      try {
        savedServerProforma = await api.post(
          '/proformas',
          {
            local_id: proformaLocalId,
            proforma_number: quoteNumber,
            customer_name: buyerName || null,
            customer_phone: buyerPhone || null,
            valid_until: validUntil,
            discount: quoteDiscount,
            items: quoteItems,
          },
          { timeout: 4000, noRetry: true }
        );
      } catch (err) {
        if (shouldFallBackOffline(err)) {
          savedServerProforma = await saveOfflineProforma({
            local_id: proformaLocalId,
            proforma_number: quoteNumber,
            seller_id: user?.id ?? 0,
            seller_name: user?.name || '',
            customer_name: buyerName || null,
            customer_phone: buyerPhone || null,
            valid_until: validUntil,
            discount: quoteDiscount,
            items: quoteItems,
          });
        } else {
          throw err;
        }
      }

      setReceipt({
        proforma_id: savedServerProforma?.id ? Number(savedServerProforma.id) : undefined,
        receipt_number: savedServerProforma?.proforma_number || quoteNumber,
        created_at: savedServerProforma?.created_at || createdAt,
        seller_name: user?.name || '',
        customer_name: buyerName || undefined,
        customer_phone: buyerPhone || undefined,
        is_proforma: true,
        valid_until: savedServerProforma?.valid_until || validUntil,
        items: quoteItems.map((i) => ({
          product_id: i.product_id,
          product_name: i.product_name,
          category_name: i.category_name,
          quantity: i.quantity,
          unit_price: i.unit_price,
          subtotal: i.subtotal,
        })),
        subtotal: quoteSubtotal,
        discount: quoteDiscount,
        total: quoteTotal,
        payment_method: payment,
        // No amount_paid, no change, no sync state — none of them exist yet.
      });
    } catch (err: any) {
      console.error('Pro forma failed', err);
      flash(err?.message || t('pos.proformaFailed'));
    } finally {
      quoteLockRef.current = false;
      setQuoting(false);
    }
  }

  async function checkout(skipQr = false, paymentReference?: string) {
    if (cart.length === 0 || checkingOut || checkoutLockRef.current || quoteLockRef.current) return;
    const { lines: activeCart, clamped } = resolveCommittedCart();
    if (clamped) return;

    // Validate live stock levels before committing so stale cart max_stock can't oversell
    for (const line of activeCart) {
      const fresh = productById.get(line.product_id);
      if (fresh && line.quantity > Number(fresh.stock_quantity) + 0.0001) {
        flash(
          t('pos.onlyLeft', {
            count: Number(fresh.stock_quantity),
            unit: fresh.unit,
            name: fresh.name,
          })
        );
        return;
      }
    }

    const saleSubtotal = activeCart.reduce((s, l) => s + Math.round(l.unit_price * l.quantity * 100) / 100, 0);
    const saleMaxDisc = (saleSubtotal * maxDiscountPercent) / 100;
    const saleDiscount = Math.min(requestedDiscount, saleMaxDisc, saleSubtotal);
    const saleTotal = Math.max(0, saleSubtotal - saleDiscount);
    const salePaid = payment === 'cash' ? Number(amountPaid || saleTotal) : saleTotal;
    const saleChange = Math.max(0, salePaid - saleTotal);
    const saleShortPaid = payment === 'cash' && amountPaid !== '' && Number(amountPaid) < saleTotal;

    if (saleShortPaid) {
      flash(t('pos.shortPaidToast'));
      return;
    }
    if (!skipQr && (payment === 'momo' || payment === 'om')) {
      setQrModal(payment);
      return;
    }
    checkoutLockRef.current = true;
    setCheckingOut(true);
    try {
      const [deviceId, receiptNumber] = await Promise.all([getDeviceId(), nextReceiptNumber()]);
      const localId = uuid();
      const createdAt = new Date().toISOString();

      const items = activeCart.map((l) => ({
        product_id: l.product_id,
        product_name: l.product_name,
        category_name: l.category_name,
        quantity: l.quantity,
        unit_price: l.unit_price,
        cost_price: l.cost_price,
        subtotal: Math.round(l.unit_price * l.quantity * 100) / 100,
      }));

      // The queue write and the local stock decrement happen in one Dexie
      // transaction, so the device can never show stock it has not sold.
      await db.transaction('rw', db.salesQueue, db.products, db.meta, async () => {
        await db.salesQueue.add({
          local_id: localId,
          receipt_number: receiptNumber,
          device_id: deviceId,
          seller_id: user?.id ?? 0,
          seller_name: user?.name || '',
          customer_name: buyerName || undefined,
          customer_phone: buyerPhone || undefined,
          items,
          subtotal: saleSubtotal,
          discount: saleDiscount,
          total: saleTotal,
          payment_method: payment,
          amount_paid: salePaid,
          payment_reference: paymentReference || null,
          payment_verified: payment === 'momo' || payment === 'om' ? Boolean(skipQr) : true,
          created_at: createdAt,
          status: 'pending',
          attempts: 0,
        });

        for (const line of activeCart) {
          const product = await db.products.get(line.product_id);
          if (product) {
            await db.products.update(line.product_id, {
              stock_quantity: Math.max(0, Number(product.stock_quantity) - line.quantity),
            });
          }
        }

        await db.meta.delete(META.cart);
      });

      trackEvent('sale_completed', {
        receipt_number: receiptNumber,
        total: saleTotal,
        discount: saleDiscount,
        payment_method: payment,
        item_count: items.length,
        seller_id: user?.id,
        seller_name: user?.name,
        has_customer: Boolean(buyerPhone || buyerName),
      }).catch(() => {});

      setReceipt({
        receipt_number: receiptNumber,
        created_at: createdAt,
        seller_name: user?.name || '',
        customer_name: buyerName || undefined,
        customer_phone: buyerPhone || undefined,
        items: items.map((i) => ({
          product_id: i.product_id,
          product_name: i.product_name,
          category_name: i.category_name,
          quantity: i.quantity,
          unit_price: i.unit_price,
          subtotal: i.subtotal,
        })),
        subtotal: saleSubtotal,
        discount: saleDiscount,
        total: saleTotal,
        payment_method: payment,
        amount_paid: salePaid,
        change: saleChange,
        synced: false,
      });

      setCart([]);
      setQtyDrafts({});
      setAmountPaid('');
      setDiscountInput('');
      setCustomerName('');
      setCustomerPhone('');
      setShowDiscount(false);
      setCartOpen(false);
      refreshPendingCount();
      runSync(); // fire and forget — the sale is already safe on this device
    } catch (err) {
      console.error('Checkout failed', err);
      flash(t('pos.saveFailed'));
    } finally {
      checkoutLockRef.current = false;
      setCheckingOut(false);
    }
  }

  const cartPanel = (
    <>
      <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-royal-100/70">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-royal-50 text-royal-600 flex items-center justify-center shrink-0">
            <ShoppingCart size={16} />
          </div>
          <div className="min-w-0">
            <div className="section-title truncate">{t('pos.cart')}</div>
            {itemCount > 0 && (
              <div className="text-[11px] text-ink-400 leading-tight tabular-nums">
                {t(itemCount === 1 ? 'pos.item' : 'pos.items', { count: itemCount })}
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {cart.length > 0 && (
            <button
              onClick={clearCart}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-2.5 rounded-xl text-xs font-semibold
                         text-danger transition active:scale-95 hover:bg-danger-soft"
            >
              <Trash2 size={14} /> {t('pos.clear')}
            </button>
          )}
          <button
            onClick={() => setCartOpen(false)}
            className="md:hidden w-11 h-11 -mr-2 rounded-xl flex items-center justify-center text-ink-400 active:scale-95"
            aria-label={t('pos.closeCart')}
          >
            <X size={20} />
          </button>
        </div>
      </div>

      {/* One scroller for the lines plus the summary, so the total bar sticks to
          the bottom while the basket scrolls underneath it. */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
        <div className="min-h-full flex flex-col">
          {(cart || []).length === 0 ? (
            <EmptyState icon={ShoppingCart} title={t('pos.cart')} body={t('pos.cartEmpty')} />
          ) : (
            <ul className="divide-y divide-royal-100/70">
              {(cart || []).map((l) => {
                if (!l) return null;
                const editing = priceEdit && priceEdit.product_id === l.product_id ? priceEdit : null;
                const overridden = Math.abs(l.unit_price - l.list_price) > 0.001;
                const raised = l.unit_price > l.list_price;
                return (
                  <li key={l.product_id} className="px-4 py-3">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-ink-900 leading-snug">{l.product_name}</div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <button
                            onClick={() => openPriceEditor(l)}
                            className={`chip-off !px-2.5 tabular-nums ${
                              overridden ? '!bg-royal-50 !border-royal-200 !text-royal-700' : ''
                            } ${editing ? '!border-royal-400' : ''}`}
                            aria-expanded={Boolean(editing)}
                          >
                            <Pencil size={12} className="opacity-60" />
                            {formatMoney(l.unit_price)}
                            <span className="font-medium text-ink-400">/ {l.unit}</span>
                          </button>
                          {overridden && (
                            <span className={raised ? 'badge-info' : 'badge-warning'}>
                              {raised ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
                              <span className="tabular-nums line-through">{formatMoney(l.list_price)}</span>
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        onClick={() => removeLine(l.product_id)}
                        className="shrink-0 w-11 h-11 -mr-2 -mt-1.5 rounded-xl flex items-center justify-center
                                   text-ink-300 transition active:scale-95 hover:text-danger hover:bg-danger-soft"
                        aria-label={t('pos.removeLine', { name: l.product_name })}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>

                    {editing && (
                      <div className="mt-2.5 rounded-xl border border-royal-100 bg-royal-50/60 p-2.5 animate-fade-in">
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            inputMode="decimal"
                            autoFocus
                            value={editing.value}
                            onChange={(e) =>
                              setPriceEdit({ product_id: l.product_id, value: e.target.value, clamped: false })
                            }
                            onFocus={(e) => e.currentTarget.select()}
                            onBlur={() => commitPrice(l)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitPrice(l);
                              if (e.key === 'Escape') setPriceEdit(null);
                            }}
                            className="input flex-1 min-w-0 tabular-nums font-semibold"
                            aria-label={t('pos.unitPriceFor', { name: l.product_name })}
                          />
                          <button onClick={() => commitPrice(l)} className="btn-primary shrink-0">
                            <Check size={16} /> {t('common.done')}
                          </button>
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-ink-500 tabular-nums">
                            {t('pos.minimumPrice', { price: formatMoney(l.min_price) })}
                          </span>
                          {overridden && (
                            <button onClick={() => resetPrice(l)} className="link-action tabular-nums">
                              {t('pos.resetPrice', { price: formatMoney(l.list_price) })}
                            </button>
                          )}
                        </div>
                        {editing.clamped && (
                          <div className="mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold text-danger">
                            <CircleAlert size={14} className="shrink-0 mt-px" />
                            <span className="tabular-nums">
                              {t('pos.belowMinimum', { price: formatMoney(l.min_price) })}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="mt-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => changeQty(l.product_id, -1)}
                          className="w-11 h-11 rounded-xl border border-royal-100 bg-white text-ink-700
                                     flex items-center justify-center transition active:scale-95 hover:border-royal-200"
                          aria-label={t('pos.decreaseQuantity', { name: l.product_name })}
                        >
                          <Minus size={16} />
                        </button>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="any"
                          value={qtyDrafts[l.product_id] ?? String(l.quantity)}
                          onChange={(e) => setQtyDraft(l.product_id, e.target.value)}
                          onBlur={() => commitQtyDraft(l.product_id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitQtyDraft(l.product_id);
                          }}
                          className="w-14 h-11 text-center text-base sm:text-sm font-bold tabular-nums text-ink-900
                                     rounded-xl border border-royal-100 outline-none transition focus:border-royal-400"
                          aria-label={t('pos.quantityOf', { name: l.product_name })}
                        />
                        <button
                          onClick={() => changeQty(l.product_id, 1)}
                          disabled={l.quantity >= liveMaxStock(l)}
                          className="w-11 h-11 rounded-xl border border-royal-100 bg-white text-ink-700
                                     flex items-center justify-center transition active:scale-95 hover:border-royal-200
                                     disabled:opacity-30 disabled:pointer-events-none"
                          aria-label={t('pos.increaseQuantity', { name: l.product_name })}
                        >
                          <Plus size={16} />
                        </button>
                      </div>
                      <div className="font-display font-bold text-[15px] tabular-nums text-ink-900">
                        {formatMoney(l.unit_price * l.quantity)}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex-1" />

          {cart.length > 0 && (
            <div className="sticky bottom-0 glass border-x-0 border-b-0 border-t-royal-100 px-4 pt-3.5 pb-safe space-y-3">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-ink-500">{t('pos.subtotal')}</span>
                <span className="font-semibold tabular-nums text-ink-700">{formatMoney(subtotal)}</span>
              </div>

              {maxDiscountPercent > 0 &&
                (showDiscount ? (
                  <div>
                    <label className="label flex items-center justify-between gap-2">
                      <span>{t('pos.discount')}</span>
                      <span className="normal-case tracking-normal text-ink-400 font-medium tabular-nums">
                        {t('pos.discountLimit', { percent: maxDiscountPercent, amount: formatMoney(maxDiscountValue) })}
                      </span>
                    </label>
                    <input
                      type="number"
                      inputMode="decimal"
                      className="input tabular-nums"
                      placeholder="0"
                      value={discountInput}
                      onChange={(e) => setDiscountInput(e.target.value)}
                    />
                    {discountCapped && (
                      <div className="mt-1.5 flex items-center gap-1 text-xs font-medium text-warning">
                        <CircleAlert size={12} /> {t('pos.discountCapped', { percent: maxDiscountPercent })}
                      </div>
                    )}
                  </div>
                ) : (
                  <button onClick={() => setShowDiscount(true)} className="link-action">
                    <Percent size={14} /> {t('pos.applyDiscount')}
                  </button>
                ))}

              {discount > 0 && (
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-ink-500">{t('pos.discount')}</span>
                  <span className="font-semibold tabular-nums text-royal-600">− {formatMoney(discount)}</span>
                </div>
              )}

              {/* The dashed rule is the receipt motif — it marks where the tally ends. */}
              <div className="ticket-edge h-0.5" aria-hidden="true" />

              <div className="flex items-end justify-between gap-3">
                <span className="text-[11px] font-bold uppercase tracking-wider text-ink-500 pb-1">
                  {t('pos.total')}
                </span>
                <span className="font-display font-extrabold text-[26px] leading-none tracking-tight tabular-nums text-royal-700">
                  {formatMoney(total)}
                </span>
              </div>

              {/* Optional on a walk-in sale, required in practice on a quote —
                  a pro forma with no name on it is of no use to the customer. */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="label" htmlFor="customer-name">
                    {t('pos.customerName')}
                  </label>
                  <input
                    id="customer-name"
                    type="text"
                    className="input text-xs"
                    placeholder={t('pos.customerNamePlaceholder')}
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    maxLength={CUSTOMER_NAME_MAX}
                    autoComplete="off"
                    autoCapitalize="words"
                    enterKeyHint="next"
                  />
                </div>
                <div>
                  <label className="label" htmlFor="customer-phone">
                    {t('pos.customerPhone')}
                  </label>
                  <input
                    id="customer-phone"
                    type="tel"
                    inputMode="tel"
                    className="input text-xs"
                    placeholder={t('pos.customerPhonePlaceholder')}
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    maxLength={CUSTOMER_PHONE_MAX}
                    autoComplete="off"
                    enterKeyHint="done"
                  />
                </div>
              </div>

              <div>
                <label className="label">{t('pos.paymentMethod')}</label>
                {/* Three across at every size: the cart is a narrow column on a
                    desktop (372px) just as it is a sheet on a phone (343px), so a
                    viewport breakpoint tells us nothing. Five across leaves 71px,
                    which splits "Orange Money" over two lines. */}
                <div className="grid grid-cols-3 gap-1.5">
                  {PAYMENT_ORDER.map((m) => (
                    <button
                      key={m}
                      onClick={() => setPayment(m)}
                      className={`min-h-[44px] rounded-xl px-1 py-2 text-[10px] sm:text-[11px] font-semibold leading-tight
                                  transition active:scale-95 flex flex-col items-center justify-center gap-0.5 ${
                                    payment === m
                                      ? m === 'momo'
                                        ? 'bg-amber-600 text-white shadow-amber-500/20'
                                        : m === 'om'
                                        ? 'bg-orange-600 text-white shadow-orange-500/20'
                                        : 'bg-royal-600 text-white shadow-royal-glow'
                                      : 'bg-white text-ink-500 border border-royal-100 hover:border-royal-200'
                                  }`}
                    >
                      <span>{t(`payment.${m}`)}</span>
                    </button>
                  ))}
                </div>
              </div>

              {(payment === 'momo' || payment === 'om') && (
                <div className="inset-well !p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium text-stone-700 dark:text-stone-300">
                    <span>{payment === 'momo' ? 'MTN Mobile Money' : 'Orange Money'}</span>
                    <button
                      type="button"
                      onClick={() => setQrModal(payment)}
                      className="text-xs font-bold text-royal-600 hover:underline flex items-center gap-1.5
                                 min-h-[44px] px-1 -my-1.5"
                    >
                      <QrCode size={14} className="shrink-0" />
                      {t('pos.showPaymentQr')}
                    </button>
                  </div>
                </div>
              )}

              {payment === 'card' && (
                <div className="inset-well !p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium text-stone-700 dark:text-stone-300">
                    <span>{t('mercy.title')}</span>
                    <button
                      type="button"
                      onClick={() => setQrModal('card')}
                      disabled={cart.length === 0 || total < 100}
                      className="text-xs font-bold text-emerald-700 hover:underline flex items-center gap-1.5
                                 min-h-[44px] px-1 -my-1.5 disabled:opacity-40"
                    >
                      <QrCode size={14} className="shrink-0" />
                      {t('mercy.cardGatewayBtn')}
                    </button>
                  </div>
                </div>
              )}

              {payment === 'cash' && (
                <div>
                  <label className="label">{t('pos.amountReceived')}</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    className="input tabular-nums"
                    placeholder={String(Math.round(total))}
                    value={amountPaid}
                    onChange={(e) => setAmountPaid(e.target.value)}
                  />
                  {change > 0 && (
                    <div className="mt-1.5 text-[13px] font-semibold text-royal-600 tabular-nums">
                      {t('pos.changeDue', { amount: formatMoney(change) })}
                    </div>
                  )}
                  {shortPaid && (
                    <div className="field-error tabular-nums">
                      {t('pos.shortBy', { amount: formatMoney(total - Number(amountPaid)) })}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleProforma}
                  disabled={cart.length === 0 || checkingOut || quoting}
                  className="min-h-[52px] rounded-2xl border border-royal-200 bg-white text-royal-700 hover:bg-royal-50 font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition active:scale-[0.98] disabled:opacity-40 disabled:pointer-events-none"
                >
                  {quoting ? <Loader2 size={16} className="animate-spin" /> : <FileText size={16} />}
                  {t('pos.proforma')}
                </button>
                <button
                  type="button"
                  onClick={() => checkout()}
                  disabled={checkingOut || shortPaid || cart.length === 0}
                  className="btn-primary w-full !min-h-[52px] !rounded-2xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5"
                >
                  {checkingOut ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                  {checkingOut ? t('common.saving') : t('pos.completeSale', { amount: formatMoney(total) })}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );

  return (
    <div className="flex flex-col md:flex-row h-full min-h-0">
      {/* ---- Product browser ----
           min-w-0 matters: without it a flex child refuses to shrink below its
           content width and shoves the cart column off the right edge on tablets. */}
      <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overscroll-contain">
        {/* The only frosted surface over the grid — the tiles scroll beneath it. */}
        <div className="sticky top-0 z-20 glass border-x-0 border-t-0 border-b-royal-100/70 px-3 sm:px-4 py-3 space-y-2.5">
          <div className="flex gap-2">
            <div className="relative flex-1 min-w-0">
              <ScanLine
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-300 pointer-events-none"
                size={20}
              />
              <input
                ref={searchRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={t('pos.searchPlaceholder')}
                className="input h-12 rounded-2xl pl-11 pr-12 text-base font-medium"
                autoComplete="off"
                enterKeyHint="search"
              />
              {search && (
                <button
                  onClick={() => {
                    setSearch('');
                    searchRef.current?.focus();
                  }}
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-11 h-11 rounded-xl
                             flex items-center justify-center text-ink-400 active:scale-95"
                  aria-label={t('pos.clearSearch')}
                >
                  <X size={16} />
                </button>
              )}
            </div>
            {scannerSupported() && (
              <button
                onClick={() => setScanning(true)}
                className="shrink-0 w-12 h-12 rounded-2xl bg-royal-600 text-white shadow-royal-glow
                           flex items-center justify-center transition active:scale-95 hover:bg-royal-700"
                title={t('pos.scanWithCamera')}
                aria-label={t('pos.scanWithCamera')}
              >
                <Camera size={20} />
              </button>
            )}
            <button
              onClick={() => setDigitizing(true)}
              className="shrink-0 w-12 h-12 rounded-2xl bg-emerald-600 text-white shadow-sm
                         flex items-center justify-center transition active:scale-95 hover:bg-emerald-700"
              title={t('digitalizer.posQuickBtn')}
              aria-label={t('digitalizer.posQuickBtn')}
            >
              <PackagePlus size={19} />
            </button>
          </div>

          {(categories || []).length > 0 && (
            <div className="flex gap-1.5 overflow-x-auto scrollbar-none -mx-3 px-3 sm:-mx-4 sm:px-4 pb-0.5">
              <button
                onClick={() => setActiveCategory('all')}
                className={activeCategory === 'all' ? 'chip-on' : 'chip-off'}
              >
                {t('common.all')}
              </button>
              {(categories || []).map((c) => (
                <button
                  key={c.id}
                  onClick={() => setActiveCategory(c.id)}
                  className={activeCategory === c.id ? 'chip-on' : 'chip-off'}
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="p-3 sm:p-4 pb-28 md:pb-6">
          {allProducts === undefined ? (
            <SkeletonTiles count={10} />
          ) : (list || []).length === 0 ? (
            <EmptyState icon={PackageX} title={t('pos.noCatalogTitle')} body={t('pos.noCatalogBody')} />
          ) : (filtered || []).length === 0 ? (
            <EmptyState
              icon={Search}
              title={t('pos.noMatch')}
              action={
                search || activeCategory !== 'all' ? (
                  <button
                    onClick={() => {
                      setSearch('');
                      setActiveCategory('all');
                    }}
                    className="btn-secondary"
                  >
                    {t('common.clearFilters')}
                  </button>
                ) : undefined
              }
            />
          ) : (
            /* The column count steps DOWN at md because that is where the cart
               docks and takes 380px out of the row. Counting viewport pixels
               instead gave a tablet 106px tiles while a phone got 170px. */
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-2.5 sm:gap-3">
                {grid.visible.map((p) => (
                  <ProductTile key={p.id} product={p} quantityInCart={cartQuantities.get(p.id) ?? 0} onAdd={addToCart} />
                ))}
              </div>
              {grid.hasMore && (
                <ShowMoreFooter shown={grid.visible.length} total={grid.total} onShowMore={grid.showMore} endRef={grid.endRef} />
              )}
            </>
          )}
        </div>
      </div>

      {/* ---- Floating cart bar (phones) ---- */}
      {cart.length > 0 && !cartOpen && (
        <button
          onClick={() => setCartOpen(true)}
          className="md:hidden fixed bottom-safe left-3 right-3 z-30 glass-royal rounded-2xl
                     px-3.5 min-h-[58px] flex items-center justify-between gap-3
                     transition active:scale-[0.99] animate-pop-in"
        >
          <span className="flex items-center gap-2.5 font-semibold text-sm min-w-0">
            <span className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <ShoppingCart size={16} />
            </span>
            <span className="truncate">{t(itemCount === 1 ? 'pos.item' : 'pos.items', { count: itemCount })}</span>
          </span>
          <span className="flex items-center gap-1 shrink-0">
            <span className="font-display font-extrabold text-lg tabular-nums">{formatMoney(total)}</span>
            <ChevronRight size={20} className="opacity-70" />
          </span>
        </button>
      )}

      {/* ---- Cart: docked column on desktop, full-screen sheet on phones ---- */}
      <div className="hidden md:flex md:w-[380px] lg:w-[420px] md:shrink-0 flex-col min-h-0 bg-white border-l border-royal-100/70">
        {cartPanel}
      </div>
      {cartOpen && (
        <div className="md:hidden fixed inset-0 z-40 bg-white flex flex-col pt-safe animate-fade-in">{cartPanel}</div>
      )}

      {/* ---- Transient feedback ---- */}
      {notice && (
        <div
          className="fixed left-1/2 -translate-x-1/2 top-20 z-50 max-w-[90vw] rounded-full
                     bg-ink-900 text-white text-xs font-semibold px-4 py-2.5 shadow-float text-center animate-pop-in"
        >
          {notice}
        </div>
      )}

      {scanning && <BarcodeScanner onDetected={handleScan} onClose={() => setScanning(false)} />}

      {digitizing && (
        <ProductDigitalizer
          fromPos
          onClose={() => setDigitizing(false)}
          onSaved={(savedProducts, intent) => {
            if (intent === 'add_to_cart' && Array.isArray(savedProducts) && savedProducts[0]) {
              const p = savedProducts[0];
              addToCart({
                id: Number(p.id),
                local_id: p.local_id || `srv-${p.id}`,
                name: p.name,
                sku: p.sku ?? null,
                barcode: p.barcode ?? null,
                category_id: p.category_id ? Number(p.category_id) : null,
                category_name: p.category_name ?? null,
                price: Number(p.price) || 0,
                min_price: Number(p.min_price ?? p.price) || 0,
                cost: Number(p.cost) || 0,
                stock_quantity: Math.max(1, Number(p.stock_quantity) || 1),
                unit: p.unit || 'pcs',
                low_stock_threshold: Number(p.low_stock_threshold ?? 5) || 5,
                supplier: p.supplier ?? null,
                image_url: p.image_url ?? null,
                active: true,
              });
            }
          }}
        />
      )}

      {qrModal && (
        <MoMoQRCode
          provider={qrModal}
          amount={total}
          merchantNumber={qrModal === 'momo' ? store?.momo_number : qrModal === 'om' ? store?.om_number : undefined}
          storeName={store?.name}
          currency={store?.currency || 'XAF'}
          customerPhone={customerPhone}
          customerName={customerName}
          onClose={() => setQrModal(null)}
          onConfirmPayment={(ref) => {
            setQrModal(null);
            checkout(true, ref);
          }}
        />
      )}

      {receipt && (
        <ReceiptModal
          receipt={receipt}
          onClose={() => setReceipt(null)}
          closeLabel={t('receipt.newSale')}
          onEdit={
            receipt.is_proforma && receipt.proforma_id
              ? () => {
                  setEditingSavedProforma({
                    id: receipt.proforma_id,
                    reference: receipt.receipt_number,
                    customer_name: receipt.customer_name,
                    customer_phone: receipt.customer_phone,
                    discount: receipt.discount,
                    valid_until: receipt.valid_until,
                    items: receipt.items,
                  });
                }
              : undefined
          }
        />
      )}

      {editingSavedProforma && (
        <ReceiptEditorModal
          mode="proforma"
          initial={editingSavedProforma}
          onClose={() => setEditingSavedProforma(null)}
          onSaved={(updated) => {
            setEditingSavedProforma(null);
            setReceipt({
              proforma_id: Number(updated.id),
              receipt_number: updated.proforma_number,
              created_at: updated.created_at,
              seller_name: updated.seller_name || user?.name || '',
              customer_name: updated.customer_name || undefined,
              customer_phone: updated.customer_phone || undefined,
              is_proforma: true,
              valid_until: updated.valid_until || undefined,
              items: (updated.items || []).map((i: any) => ({
                product_id: i.product_id != null ? Number(i.product_id) : null,
                product_name: i.product_name,
                category_name: i.category_name ?? null,
                quantity: Number(i.quantity),
                unit_price: Number(i.unit_price),
                subtotal: Number(i.subtotal),
              })),
              subtotal: Number(updated.subtotal ?? updated.total),
              discount: Number(updated.discount ?? 0),
              total: Number(updated.total),
              payment_method: payment,
            });
          }}
        />
      )}
    </div>
  );
}
