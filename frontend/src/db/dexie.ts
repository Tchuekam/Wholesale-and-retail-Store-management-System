import Dexie, { type Table } from 'dexie';

export interface Product {
  id: number; // server id or negative local id
  local_id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  category_id: number | null;
  category_name: string | null;
  price: number;
  /** Floor a seller may not go under. Defaults to `price` on the server. */
  min_price: number;
  cost: number;
  stock_quantity: number;
  unit: string;
  low_stock_threshold: number;
  supplier: string | null;
  image_url: string | null;
  active: boolean;
  updated_at?: string;
}

export interface Category {
  id: number;
  name: string;
}

export interface Customer {
  id: number;
  local_id: string;
  name: string;
  phone: string | null;
  email?: string | null;
  total_spent: number;
  visit_count: number;
  loyalty_points?: number;
  created_at: string;
}

export interface Expense {
  id: number;
  local_id: string;
  category: string;
  amount: number;
  description: string | null;
  seller_id: number;
  created_at: string;
}

export interface LocalStockMovement {
  id: number;
  local_id: string;
  product_id: number;
  product_name: string;
  unit: string;
  type: string;
  quantity: number;
  balance_after: number | null;
  note: string | null;
  created_by_name: string | null;
  created_at: string;
}

export interface LocalProformaItem {
  product_id?: number | null;
  product_name: string;
  category_name?: string | null;
  quantity: number;
  unit_price: number;
  subtotal: number;
}

export interface LocalProforma {
  id: number;
  local_id: string;
  proforma_number: string;
  seller_id: number;
  seller_name: string;
  customer_name: string | null;
  customer_phone: string | null;
  subtotal: number;
  discount: number;
  total: number;
  valid_until: string | null;
  note: string | null;
  status: 'open' | 'converted' | 'cancelled';
  converted_sale_id?: number | null;
  items: LocalProformaItem[];
  created_at: string;
  updated_at?: string | null;
}

export interface LocalDue {
  id: number;
  local_id: string;
  due_type: 'payable' | 'receivable';
  party_name: string;
  party_phone: string | null;
  reference: string | null;
  total_amount: number;
  amount_paid: number;
  balance_due: number;
  status: 'unpaid' | 'partial' | 'paid' | 'cancelled';
  due_date: string | null;
  note: string | null;
  payment_count: number;
  last_paid_at: string | null;
  created_at: string;
}

export interface LocalDuePayment {
  id: number;
  local_id: string;
  due_id: number;
  amount: number;
  payment_method: string;
  reference: string | null;
  note: string | null;
  paid_at: string;
  recorded_by_name: string | null;
}

export interface LocalSupplier {
  id: number;
  local_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address?: string | null;
  notes?: string | null;
  lead_time_days: number;
  product_count?: number;
  order_count?: number;
  created_at: string;
}

export interface OutboxItem {
  id: string; // uuid
  entity_type:
    | 'product'
    | 'inventory'
    | 'customer'
    | 'expense'
    | 'category'
    | 'store'
    | 'proforma'
    | 'due'
    | 'due_payment'
    | 'supplier';
  action: 'create' | 'update' | 'delete' | 'convert';
  payload: Record<string, any>;
  status: 'pending' | 'synced' | 'error';
  created_at: string;
  attempts: number;
  last_error?: string | null;
  next_retry_at?: string | null;
}

export interface QueuedSaleItem {
  product_id: number | null;
  product_name: string;
  category_name: string | null;
  quantity: number;
  unit_price: number;
  cost_price: number;
  subtotal: number;
}

export type PaymentMethod = 'cash' | 'momo' | 'om' | 'card' | 'credit' | 'other';

export interface QueuedSale {
  local_id: string; // uuid, primary key — the server's idempotency key
  receipt_number: string;
  device_id: string;
  seller_id: number;
  seller_name: string;
  customer_name?: string;
  customer_phone?: string;
  items: QueuedSaleItem[];
  subtotal: number;
  discount: number;
  total: number;
  payment_method: PaymentMethod;
  amount_paid: number;
  payment_reference?: string | null;
  payment_verified?: boolean;
  created_at: string;
  status: 'pending' | 'synced' | 'error';
  /** How many push attempts have failed. Permanent/maxed errors transition to 'error' for user retry. */
  attempts: number;
  last_error?: string | null;
  next_retry_at?: string | null;
  synced_at?: string;
  server_id?: number;
}

export interface Meta {
  key: string;
  value: string;
}

export interface TelemetryEvent {
  id: string; // uuid
  event: string;
  properties: Record<string, any>;
  created_at: string;
  status: 'pending' | 'flushed';
  attempts: number;
}

/** One app session — opened on launch, closed on pagehide/visibilityhidden. */
export interface SessionRecord {
  id: string; // session_id (sess_…)
  install_id: string;
  device_id: string | null;
  user_id: string | null;
  store_id: string | null;
  app_version: string;
  platform: string;
  started_at: string;
  /** Updated on every user interaction. Used for crash-recovery duration. */
  last_activity_at: string;
  ended_at: string | null;
  duration_ms: number | null;
  screen_count: number;
  recovered: boolean; // true if this session was closed via crash-recovery
}

/** Local error event — mirrors a subset to Dexie for fleet analysis. */
export interface LocalErrorEvent {
  id: string;
  session_id: string;
  install_id: string;
  error_type: string;
  message: string;
  stack: string | null;
  fingerprint: string;
  screen: string | null;
  created_at: string;
  synced: boolean;
}

/** Local performance measurement. */
export interface PerfEvent {
  id: string;
  session_id: string;
  name: string;
  duration_ms: number;
  tier: 'good' | 'warn' | 'slow' | 'critical';
  metadata: Record<string, any>;
  created_at: string;
}

export interface CachedBroadcast {
  id: string;
  title: string;
  message: string;
  badge?: string;
  image_url?: string;
  cta_label?: string;
  cta_url?: string;
  type: 'banner' | 'modal' | 'ticker';
  start_at: string;
  expires_at: string;
  dismissed: boolean;
  impressions_count: number;
  last_shown_at?: string;
}

export interface LocalVisualSignature {
  id: string; // server id as string or local uuid
  server_id?: number | null;
  product_id: number;
  product_name?: string | null;
  category_id?: number | null;
  category_name?: string | null;
  embedding: number[];
  thumbnail_url?: string | null;
  label?: string | null;
  created_at: string;
}

/**
 * Local database for one device.
 *
 * `salesQueue` is the source of truth for anything sold on this device until the
 * server confirms it. Nothing is ever deleted from it on failure — a sale is only
 * ever marked 'synced', never dropped.
 */
class MarketDB extends Dexie {
  products!: Table<Product, number>;
  categories!: Table<Category, number>;
  customers!: Table<Customer, number>;
  expenses!: Table<Expense, number>;
  outboxQueue!: Table<OutboxItem, string>;
  salesQueue!: Table<QueuedSale, string>;
  meta!: Table<Meta, string>;
  telemetryEvents!: Table<TelemetryEvent, string>;
  cachedBroadcasts!: Table<CachedBroadcast, string>;
  sessions!: Table<SessionRecord, string>;
  errorEvents!: Table<LocalErrorEvent, string>;
  perfEvents!: Table<PerfEvent, string>;
  visualSignatures!: Table<LocalVisualSignature, string>;
  stockMovements!: Table<LocalStockMovement, number>;
  proformas!: Table<LocalProforma, number>;
  dues!: Table<LocalDue, number>;
  duePayments!: Table<LocalDuePayment, number>;
  suppliers!: Table<LocalSupplier, number>;

  constructor() {
    super('SupermarketPOS');

    this.version(1).stores({
      products: 'id, local_id, name, barcode, category_id',
      categories: 'id, name',
      salesQueue: 'local_id, status, created_at',
      meta: 'key',
    });

    // v2 adds SKU lookup, receipt numbers and the retry counter. Sales that were
    // parked in the old permanent 'error' state are returned to the retry queue
    // so nothing stays stranded after the upgrade.
    this.version(2)
      .stores({
        products: 'id, local_id, name, sku, barcode, category_id',
        categories: 'id, name',
        salesQueue: 'local_id, status, created_at, seller_id',
        meta: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('salesQueue')
          .toCollection()
          .modify((sale: any) => {
            if (sale.status === 'error' || sale.status !== 'synced') sale.status = 'pending';
            sale.attempts = sale.attempts ?? 0;
            sale.discount = sale.discount ?? 0;
            sale.subtotal = sale.subtotal ?? sale.total ?? 0;
            sale.receipt_number = sale.receipt_number ?? '';
            sale.device_id = sale.device_id ?? '';
            sale.seller_id = sale.seller_id ?? 0;
            sale.items = (sale.items ?? []).map((i: any) => ({
              ...i,
              cost_price: i.cost_price ?? 0,
              category_name: i.category_name ?? null,
            }));
          });
      });

    // v3 adds offline telemetry and broadcast ads caching
    this.version(3).stores({
      products: 'id, local_id, name, sku, barcode, category_id',
      categories: 'id, name',
      salesQueue: 'local_id, status, created_at, seller_id',
      meta: 'key',
      telemetryEvents: 'id, event, status, created_at',
      cachedBroadcasts: 'id, type, start_at, expires_at, dismissed',
    });

    // v4 adds full offline customers, expenses, and outbox queue
    this.version(4).stores({
      products: 'id, local_id, name, sku, barcode, category_id',
      categories: 'id, name',
      customers: 'id, local_id, name, phone, created_at',
      expenses: 'id, local_id, category, amount, created_at, seller_id',
      outboxQueue: 'id, entity_type, action, status, created_at',
      salesQueue: 'local_id, status, created_at, seller_id',
      meta: 'key',
      telemetryEvents: 'id, event, status, created_at',
      cachedBroadcasts: 'id, type, start_at, expires_at, dismissed',
    });

    // v5 adds session records, local error events, and performance events
    // for the full observability platform.
    this.version(5).stores({
      products: 'id, local_id, name, sku, barcode, category_id',
      categories: 'id, name',
      customers: 'id, local_id, name, phone, created_at',
      expenses: 'id, local_id, category, amount, created_at, seller_id',
      outboxQueue: 'id, entity_type, action, status, created_at',
      salesQueue: 'local_id, status, created_at, seller_id',
      meta: 'key',
      telemetryEvents: 'id, event, status, created_at',
      cachedBroadcasts: 'id, type, start_at, expires_at, dismissed',
      // New in v5:
      sessions: 'id, install_id, started_at, ended_at',
      errorEvents: 'id, session_id, fingerprint, created_at, synced',
      perfEvents: 'id, session_id, name, created_at',
    });

    // v6 adds offline neural visual product memory (1024-dim MobileNetV3 embeddings)
    this.version(6).stores({
      products: 'id, local_id, name, sku, barcode, category_id',
      categories: 'id, name',
      customers: 'id, local_id, name, phone, created_at',
      expenses: 'id, local_id, category, amount, created_at, seller_id',
      outboxQueue: 'id, entity_type, action, status, created_at',
      salesQueue: 'local_id, status, created_at, seller_id',
      meta: 'key',
      telemetryEvents: 'id, event, status, created_at',
      cachedBroadcasts: 'id, type, start_at, expires_at, dismissed',
      sessions: 'id, install_id, started_at, ended_at',
      errorEvents: 'id, session_id, fingerprint, created_at, synced',
      perfEvents: 'id, session_id, name, created_at',
      visualSignatures: 'id, product_id, created_at',
    });

    // v7 adds full offline tables for stock movements, proformas, dues, due payments & suppliers
    this.version(7).stores({
      products: 'id, local_id, name, sku, barcode, category_id',
      categories: 'id, name',
      customers: 'id, local_id, name, phone, created_at',
      expenses: 'id, local_id, category, amount, created_at, seller_id',
      outboxQueue: 'id, entity_type, action, status, created_at',
      salesQueue: 'local_id, status, created_at, seller_id',
      meta: 'key',
      telemetryEvents: 'id, event, status, created_at',
      cachedBroadcasts: 'id, type, start_at, expires_at, dismissed',
      sessions: 'id, install_id, started_at, ended_at',
      errorEvents: 'id, session_id, fingerprint, created_at, synced',
      perfEvents: 'id, session_id, name, created_at',
      visualSignatures: 'id, product_id, created_at',
      stockMovements: 'id, local_id, product_id, type, created_at',
      proformas: 'id, local_id, proforma_number, status, created_at',
      dues: 'id, local_id, due_type, status, due_date, created_at',
      duePayments: 'id, local_id, due_id, paid_at',
      suppliers: 'id, local_id, name',
    });
  }
}

export const db = new MarketDB();

export async function getMeta(key: string): Promise<string | undefined> {
  const row = await db.meta.get(key);
  return row?.value;
}

export async function setMeta(key: string, value: string) {
  await db.meta.put({ key, value });
}

export async function getJsonMeta<T>(key: string): Promise<T | null> {
  const raw = await getMeta(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function setJsonMeta(key: string, value: unknown) {
  await setMeta(key, JSON.stringify(value));
}

export const META = {
  storeProfile: 'store_profile',
  deviceId: 'device_id',
  receiptSeq: 'receipt_seq',
  /** Quote counter. Separate from `receiptSeq` — a quote is not a sale and must
   *  never consume a receipt number the tax record expects to be sequential. */
  proformaSeq: 'proforma_seq',
  lastCatalogPull: 'last_catalog_pull',
  /** Version of the catalog held locally; lets the hub answer "unchanged". */
  catalogVersion: 'catalog_version',
  cart: 'open_cart',
  permissions: 'permissions',
} as const;

/**
 * Standard RFC4122 v4 collision-resistant UUID generator using Web Crypto.
 */
export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * A short, stable id for this installation. It makes receipt numbers unique
 * across tills without any coordination between devices — which matters because
 * two offline tills cannot agree on a shared counter.
 */
export async function getDeviceId(): Promise<string> {
  let id = await getMeta(META.deviceId);
  if (!id) {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes);
      id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    } else {
      id = (Math.random().toString(36).slice(2, 6) + Math.random().toString(36).slice(2, 6)).toUpperCase();
    }
    await setMeta(META.deviceId, id);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('dexie_device_id', id);
    }
  } catch {}
  return id;
}

/** Next receipt number for this device, e.g. `A7F2-0042`. Works fully offline. */
export async function nextReceiptNumber(): Promise<string> {
  const deviceId = await getDeviceId();
  const current = Number((await getMeta(META.receiptSeq)) || '0') + 1;
  await setMeta(META.receiptSeq, String(current));
  return `${deviceId}-${String(current).padStart(4, '0')}`;
}

/**
 * Next quote reference for this device, e.g. `PRO-A7F2-0007`.
 */
export async function nextProformaNumber(): Promise<string> {
  const deviceId = await getDeviceId();
  const current = Number((await getMeta(META.proformaSeq)) || '0') + 1;
  await setMeta(META.proformaSeq, String(current));
  return `PRO-${deviceId}-${String(current).padStart(4, '0')}`;
}

/**
 * Count local sales and outbox edits waiting to sync (including parked 'error'
 * entries that have not yet been acknowledged by the server) for the current store.
 */
export async function getPendingSyncCount(): Promise<number> {
  const [sales, outbox] = await Promise.all([
    db.salesQueue.where('status').anyOf(['pending', 'error']).count(),
    db.outboxQueue.where('status').anyOf(['pending', 'error']).count(),
  ]);
  return sales + outbox;
}

/**
 * Reset store-scoped cached tables and offline credentials before switching to
 * a different store so catalog, sales, credentials, Admin PIN, and customer
 * data never bleed across stores. Caller must verify `getPendingSyncCount() === 0` first.
 */
export async function clearStoreCacheForSwitch(): Promise<void> {
  await Promise.all([
    db.products.clear(),
    db.categories.clear(),
    db.customers.clear(),
    db.expenses.clear(),
    db.visualSignatures.clear(),
    db.stockMovements.clear(),
    db.proformas.clear(),
    db.dues.clear(),
    db.duePayments.clear(),
    db.suppliers.clear(),
    db.salesQueue.clear(),
    db.outboxQueue.clear(),
    db.meta.bulkDelete([META.catalogVersion, META.lastCatalogPull, META.cart, META.permissions, META.storeProfile]),
  ]);
  try {
    localStorage.removeItem('magida_cached_staff');
    localStorage.removeItem('magida_offline_users');
    localStorage.removeItem('offline_credentials');
    localStorage.removeItem('magida_admin_pin');
    localStorage.removeItem('magida_admin_pin_lockout');
  } catch {}
  try {
    sessionStorage.removeItem('magida_admin_pin_unlocked_until');
  } catch {}
}
