import {
  db,
  getMeta,
  setMeta,
  setJsonMeta,
  META,
  type Product,
  type Category,
  type QueuedSale,
  type OutboxItem,
} from '../db/dexie';
import { api, isServerReachable, hasRealAuthToken, ApiError } from './api';
import { getDeviceToken } from './devicePairing';
import { setConnectionState } from './connectionState';
import { flushTelemetryQueue, track } from './telemetry';
import { syncRemoteControl } from './remoteControl';
import { syncBroadcastCampaigns } from './broadcasts';
import { cacheStaffList } from './offlineAuth';
import { readSession } from './session';
import { registerOutboxChangeListener } from './offlineData';
import { MagidaEvent } from './analytics/events';
import { trackSyncDuration } from './analytics/perfTracker';

type SyncListener = (status: SyncStatus) => void;

export interface SyncStatus {
  online: boolean;
  syncing: boolean;
  pendingCount: number;
  /** Sales and outbox operations that have failed to push at least once. */
  stuckCount: number;
  /** Sales and outbox operations parked in 'error' after permanent rejection or max retries. */
  failedCount: number;
  /** True when the Hub is online but the current device holds only an offline local token. */
  authRequired: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
}

/** Sales are pushed in chunks so a long offline stretch never sends one huge body. */
const PUSH_BATCH_SIZE = 50;
/** Synced sales older than this are pruned so the device stays fast. */
const KEEP_SYNCED_DAYS = 90;
const SYNC_INTERVAL_MS = 30_000;
const MAX_OUTBOX_ATTEMPTS = 8;
const MAX_SALE_ATTEMPTS = 10;

function computeBackoffIso(attempts: number): string {
  const delayMs = Math.min(15 * 60_000, 10_000 * Math.pow(2, Math.max(0, attempts - 1)));
  return new Date(Date.now() + delayMs).toISOString();
}

function isPermanentHttpError(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 401 &&
    err.status !== 408 &&
    err.status !== 429
  );
}

function isRetryDue(nextRetryAt: string | null | undefined, force: boolean): boolean {
  if (force || !nextRetryAt) return true;
  const dueMs = new Date(nextRetryAt).getTime();
  return !Number.isFinite(dueMs) || dueMs <= Date.now();
}

let listeners: SyncListener[] = [];
let currentStatus: SyncStatus = {
  online: false,
  syncing: false,
  pendingCount: 0,
  stuckCount: 0,
  failedCount: 0,
  authRequired: false,
  lastSyncedAt: null,
  lastError: null,
};

function emit(partial: Partial<SyncStatus>) {
  currentStatus = { ...currentStatus, ...partial };
  listeners.forEach((l) => l(currentStatus));
}

export function subscribeSyncStatus(listener: SyncListener): () => void {
  listeners.push(listener);
  listener(currentStatus);
  return () => {
    listeners = listeners.filter((l) => l !== listener);
  };
}

export async function refreshPendingCount() {
  try {
    const [pendingSales, errorSales, pendingOutbox, errorOutbox] = await Promise.all([
      db.salesQueue.where('status').equals('pending').toArray(),
      db.salesQueue.where('status').equals('error').toArray(),
      db.outboxQueue.where('status').equals('pending').toArray(),
      db.outboxQueue.where('status').equals('error').toArray(),
    ]);

    const totalPending = pendingSales.length + pendingOutbox.length;
    const failedCount = errorSales.length + errorOutbox.length;
    const stuckCount =
      pendingSales.filter((s) => (s.attempts ?? 0) > 0).length +
      pendingOutbox.filter((o) => (o.attempts ?? 0) > 0).length;

    const firstError =
      errorSales.find((s) => s.last_error)?.last_error ||
      errorOutbox.find((o) => o.last_error)?.last_error ||
      pendingSales.find((s) => s.last_error)?.last_error ||
      pendingOutbox.find((o) => o.last_error)?.last_error ||
      null;

    emit({
      pendingCount: totalPending,
      stuckCount,
      failedCount,
      ...(firstError && !currentStatus.lastError ? { lastError: firstError } : {}),
    });
  } catch {}
}

// Keep SyncIndicator immediately up to date whenever offlineData queues or edits outbox entries
registerOutboxChangeListener(() => {
  void refreshPendingCount();
});

/**
 * Re-queue any sales or outbox mutations parked in 'error' and immediately
 * force a sync cycle.
 */
export async function retryFailedSyncItems(): Promise<void> {
  await db.transaction('rw', db.salesQueue, db.outboxQueue, async () => {
    const failedSales = await db.salesQueue.where('status').equals('error').toArray();
    for (const s of failedSales) {
      await db.salesQueue.update(s.local_id, {
        status: 'pending',
        attempts: 0,
        last_error: null,
        next_retry_at: null,
      });
    }
    const failedOutbox = await db.outboxQueue.where('status').equals('error').toArray();
    for (const o of failedOutbox) {
      await db.outboxQueue.update(o.id, {
        status: 'pending',
        attempts: 0,
        last_error: null,
        next_retry_at: null,
      });
    }
  });
  await refreshPendingCount();
  await runSync({ force: true });
}

/**
 * Server stock counts do not know about sales this device has made but not yet
 * pushed. Re-apply those quantities locally so the seller sees a count that
 * matches the shelf, and so we never sell stock we have already sold.
 * Products in `excludedProductIds` (dirty/locally-created rows kept from local
 * state) already include those local deductions and MUST NOT be deducted twice.
 */
async function applyPendingSalesToLocalStock(excludedProductIds?: Set<number>) {
  const unsynced = await db.salesQueue.where('status').anyOf(['pending', 'error']).toArray();
  if (unsynced.length === 0) return;

  const soldByProduct = new Map<number, number>();
  for (const sale of unsynced) {
    for (const item of sale.items) {
      if (item.product_id == null) continue;
      if (excludedProductIds?.has(item.product_id)) continue;
      soldByProduct.set(item.product_id, (soldByProduct.get(item.product_id) ?? 0) + item.quantity);
    }
  }

  for (const [productId, quantity] of soldByProduct) {
    const product = await db.products.get(productId);
    if (!product) continue;
    await db.products.update(productId, {
      stock_quantity: Math.max(0, Number(product.stock_quantity) - quantity),
    });
  }
}

/** Pull the catalog, store profile, permissions and staff list into local storage. */
export async function pullCatalog(): Promise<{ ok: boolean; error?: string }> {
  try {
    // Tell the hub which catalog this device already holds, so an unchanged
    // catalog costs a few bytes instead of a full download and a rewrite of
    // every product row. Only when there is a local copy to keep.
    const [knownVersion, localProductCount] = await Promise.all([
      getMeta(META.catalogVersion),
      db.products.count(),
    ]);
    const query =
      knownVersion && localProductCount > 0 ? `?since_version=${encodeURIComponent(knownVersion)}` : '';
    const [data, staffRes] = await Promise.all([
      api.get<{
        unchanged?: boolean;
        catalog_version?: string;
        products: Product[];
        categories: { id: number; name: string }[];
        store: unknown;
        permissions: { max_discount_percent: number };
        synced_at: string;
      }>(`/sync/catalog${query}`),
      api.get<{ staff: any[] }>('/devices/staff-list').catch(() => ({ staff: [] })),
    ]);

    // Nothing changed on the hub since this device's last full pull. Local
    // stock is already current: sales rung up here were taken off the shelf
    // when they were sold, and any sale that reached the hub since would have
    // changed the version.
    if (data && data.unchanged === true) {
      if (staffRes?.staff?.length) await cacheStaffList(staffRes.staff);
      await setMeta(META.lastCatalogPull, data.synced_at);
      return { ok: true };
    }

    // A malformed catalog (missing/!array `products`) must never reach the
    // clear-and-replace below, or a single bad response would wipe the shelf.
    // Treat it as a failed pull and keep whatever is already on the device.
    if (!data || !Array.isArray(data.products) || !Array.isArray(data.categories)) {
      return { ok: false, error: 'The catalog response was not in the expected format.' };
    }

    // Run dirty-set inspection, catalog replace, and pending-sale re-deduction
    // inside ONE atomic Dexie transaction so a concurrent POS sale can never
    // interleave and dirty/local products are never double-deducted.
    await db.transaction('rw', db.products, db.categories, db.outboxQueue, db.salesQueue, async () => {
      const [localPendingProducts, localPendingCategories, pendingOutbox] = await Promise.all([
        db.products.filter((p) => p.id < 0).toArray(),
        db.categories.filter((c) => c.id < 0).toArray(),
        db.outboxQueue.where('status').anyOf(['pending', 'error']).toArray(),
      ]);

      const dirtyProductIds = new Set<number>();
      const deletedProductIds = new Set<number>();
      const dirtyCategoryMap = new Map<number, Category>();
      const deletedCategoryIds = new Set<number>();

      for (const item of pendingOutbox) {
        if (item.entity_type === 'product') {
          const pid = Number(item.payload?.id);
          if (pid > 0) {
            if (item.action === 'delete') deletedProductIds.add(pid);
            else dirtyProductIds.add(pid);
          }
        } else if (item.entity_type === 'inventory') {
          const pid = Number(item.payload?.product_id);
          if (pid > 0) dirtyProductIds.add(pid);
        } else if (item.entity_type === 'category') {
          const cid = Number(item.payload?.id);
          if (cid > 0) {
            if (item.action === 'delete') deletedCategoryIds.add(cid);
            else if (item.payload?.name) dirtyCategoryMap.set(cid, { id: cid, name: String(item.payload.name) });
          }
        }
      }

      const dirtyLocalProducts =
        dirtyProductIds.size > 0
          ? (await db.products.bulkGet(Array.from(dirtyProductIds))).filter((p): p is Product => Boolean(p))
          : [];
      const dirtyMap = new Map(dirtyLocalProducts.map((p) => [p.id, p]));

      // Build case-insensitive lookup of server categories so any matching local
      // negative-ID category remaps cleanly instead of creating duplicates.
      const serverCatByName = new Map<string, Category>();
      for (const c of data.categories) {
        if (c && c.name) serverCatByName.set(c.name.trim().toLowerCase(), { id: Number(c.id), name: c.name });
      }
      const remappedLocalCats = new Map<number, Category>();
      const preservedLocalCategories: Category[] = [];
      for (const lc of localPendingCategories) {
        const matched = serverCatByName.get((lc.name || '').trim().toLowerCase());
        if (matched) {
          remappedLocalCats.set(lc.id, matched);
        } else {
          preservedLocalCategories.push(lc);
        }
      }

      await db.products.clear();
      const mergedProducts = data.products
        .filter((p) => !deletedProductIds.has(p.id))
        .map((p) => {
          const dirty = dirtyMap.get(p.id);
          if (dirty) {
            const remappedCat = dirty.category_id ? remappedLocalCats.get(dirty.category_id) : undefined;
            return remappedCat ? { ...dirty, category_id: remappedCat.id, category_name: remappedCat.name } : dirty;
          }
          const shelfPrice = Number(p.price) || 0;
          return {
            ...p,
            price: shelfPrice,
            min_price: p.min_price != null ? Number(p.min_price) : shelfPrice,
            // Cashier sessions are not sent wholesale cost; store 0, not NaN.
            cost: p.cost == null ? 0 : Number(p.cost) || 0,
            stock_quantity: Number(p.stock_quantity),
            low_stock_threshold: Number(p.low_stock_threshold),
          };
        });
      await db.products.bulkPut(mergedProducts);

      // Re-insert local offline-created products so they aren't lost
      if (localPendingProducts.length > 0) {
        await db.products.bulkPut(
          localPendingProducts.map((p) => {
            const remappedCat = p.category_id ? remappedLocalCats.get(p.category_id) : undefined;
            return remappedCat ? { ...p, category_id: remappedCat.id, category_name: remappedCat.name } : p;
          })
        );
      }

      await db.categories.clear();
      const mergedCategories = data.categories
        .filter((c) => !deletedCategoryIds.has(Number(c.id)))
        .map((c) => dirtyCategoryMap.get(Number(c.id)) ?? { id: Number(c.id), name: c.name });
      await db.categories.bulkPut(mergedCategories);
      if (preservedLocalCategories.length > 0) {
        await db.categories.bulkPut(preservedLocalCategories);
      }

      // Re-deduct unsynced sales ONLY on server-fresh rows; dirty/local rows
      // kept from local state already reflect those offline sales.
      const alreadyDeductedIds = new Set<number>([
        ...dirtyProductIds,
        ...localPendingProducts.map((p) => p.id),
      ]);
      await applyPendingSalesToLocalStock(alreadyDeductedIds);
    });

    if (data.store) await setJsonMeta(META.storeProfile, data.store);
    if (data.permissions) {
      const activeUserId = readSession()?.user?.id ?? null;
      await setJsonMeta(META.permissions, {
        ...data.permissions,
        user_id: activeUserId,
      });
    }
    if (staffRes?.staff?.length) await cacheStaffList(staffRes.staff);
    await setMeta(META.lastCatalogPull, data.synced_at);
    // Always rewritten after a full pull, so the stored version describes the
    // copy now on the device (an older hub sends none).
    await setMeta(META.catalogVersion, data.catalog_version || '');
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Could not refresh the catalog' };
  }
}

async function pushBatch(
  batch: QueuedSale[]
): Promise<{ ok: boolean; synced: number; authError?: boolean; error?: string }> {
  try {
    const res = await api.post<{
      results: { local_id: string; status: string; permanent?: boolean; server_id?: number; error?: string }[];
    }>(
      '/sync/sales',
      {
        sales: batch.map((s) => ({
          local_id: s.local_id,
          receipt_number: s.receipt_number,
          device_id: s.device_id,
          seller_id: s.seller_id,
          customer_name: s.customer_name,
          customer_phone: s.customer_phone,
          subtotal: s.subtotal,
          discount: s.discount,
          total: s.total,
          payment_method: s.payment_method,
          amount_paid: s.amount_paid,
          payment_reference: s.payment_reference ?? null,
          payment_verified: s.payment_verified ?? true,
          created_at: s.created_at,
          items: s.items,
        })),
      },
      { timeout: 45_000 }
    );

    if (!res || !Array.isArray(res.results)) {
      throw new ApiError('Unexpected sync response from Store Hub.', 502);
    }

    let synced = 0;
    let firstItemError: string | undefined;
    const byId = new Map(res.results.map((r) => [r.local_id, r]));

    await db.transaction('rw', db.salesQueue, async () => {
      for (const sale of batch) {
        const result = byId.get(sale.local_id);
        if (!result) continue;

        if (result.status === 'synced' || result.status === 'already_synced') {
          await db.salesQueue.update(sale.local_id, {
            status: 'synced',
            synced_at: new Date().toISOString(),
            server_id: result.server_id,
            last_error: null,
            next_retry_at: null,
          });
          synced++;
        } else {
          const nextAttempts = (sale.attempts ?? 0) + 1;
          const errMsg = result.error || 'Server rejected this sale';
          if (!firstItemError) firstItemError = errMsg;
          const shouldPark = Boolean(result.permanent) || nextAttempts >= MAX_SALE_ATTEMPTS;
          await db.salesQueue.update(sale.local_id, {
            status: shouldPark ? 'error' : 'pending',
            attempts: nextAttempts,
            last_error: errMsg,
            next_retry_at: shouldPark ? null : computeBackoffIso(nextAttempts),
          });
        }
      }
    });

    return { ok: !firstItemError, synced, error: firstItemError };
  } catch (err: any) {
    // Split oversized batches so a large backlog never stalls on HTTP 413
    if (err instanceof ApiError && err.status === 413 && batch.length > 1) {
      const mid = Math.ceil(batch.length / 2);
      const left = await pushBatch(batch.slice(0, mid));
      const right = await pushBatch(batch.slice(mid));
      return {
        ok: left.ok && right.ok,
        synced: left.synced + right.synced,
        authError: left.authError || right.authError,
        error: left.error || right.error,
      };
    }

    if (err instanceof ApiError && err.status === 401) {
      return { ok: false, synced: 0, authError: true, error: err.message || 'Authentication required to sync sales' };
    }

    // Record failure metadata + backoff on batch items so retries remain bounded and visible
    const errMsg = err?.message || 'Could not send sales';
    const permanent = isPermanentHttpError(err);
    await db.transaction('rw', db.salesQueue, async () => {
      for (const sale of batch) {
        const nextAttempts = (sale.attempts ?? 0) + 1;
        const shouldPark = permanent || nextAttempts >= MAX_SALE_ATTEMPTS;
        await db.salesQueue.update(sale.local_id, {
          status: shouldPark ? 'error' : 'pending',
          attempts: nextAttempts,
          last_error: errMsg,
          next_retry_at: shouldPark ? null : computeBackoffIso(nextAttempts),
        });
      }
    });

    return { ok: false, synced: 0, error: errMsg };
  }
}

/** Push every due queued sale. Safe to call repeatedly — the server is idempotent. */
export async function pushQueuedSales(
  opts?: { force?: boolean }
): Promise<{ ok: boolean; synced: number; authError?: boolean; error?: string }> {
  const force = Boolean(opts?.force);
  const [allPending, unsyncedProductCreates] = await Promise.all([
    db.salesQueue.where('status').equals('pending').sortBy('created_at'),
    db.outboxQueue
      .where('status')
      .anyOf(['pending', 'error'])
      .filter((o) => o.entity_type === 'product' && o.action === 'create')
      .toArray(),
  ]);
  const pendingTempProductIds = new Set(
    unsyncedProductCreates.map((o) => Number(o.payload?.id)).filter((id) => Number.isFinite(id) && id < 0)
  );
  // Defer sales referencing an offline-created product whose create outbox item
  // has not yet succeeded, so stock deductions never land with a bogus temp ID.
  const due = allPending.filter((s) => {
    if (!isRetryDue(s.next_retry_at, force)) return false;
    if (
      pendingTempProductIds.size > 0 &&
      s.items.some((it) => it.product_id != null && it.product_id < 0 && pendingTempProductIds.has(it.product_id))
    ) {
      return false;
    }
    return true;
  });
  if (due.length === 0) return { ok: true, synced: 0 };

  let synced = 0;
  let lastError: string | undefined;
  let hadFailure = false;
  for (let i = 0; i < due.length; i += PUSH_BATCH_SIZE) {
    const result = await pushBatch(due.slice(i, i + PUSH_BATCH_SIZE));
    synced += result.synced;
    if (result.authError) {
      return { ok: false, synced, authError: true, error: result.error };
    }
    if (!result.ok) {
      hadFailure = true;
      lastError = result.error;
      // Stop further batches if Hub went unreachable mid-push
      if (result.error && /offline|unreachable|timed out/i.test(result.error)) break;
    }
  }
  return { ok: !hadFailure, synced, error: lastError };
}

function outboxPriority(item: OutboxItem): number {
  if (item.entity_type === 'category' && item.action !== 'delete') return 10;
  if (item.entity_type === 'supplier' && item.action === 'create') return 12;
  if (item.entity_type === 'product' && item.action === 'create') return 20;
  if (item.entity_type === 'customer' && item.action === 'create') return 25;
  if (item.entity_type === 'due' && item.action === 'create') return 27;
  if (item.entity_type === 'proforma' && item.action === 'create') return 28;
  if (item.entity_type === 'product' && item.action === 'update') return 30;
  if (item.entity_type === 'customer' && item.action === 'update') return 35;
  if (item.entity_type === 'proforma' && item.action === 'update') return 36;
  if (item.entity_type === 'inventory') return 40;
  if (item.entity_type === 'due_payment') return 45;
  if (item.entity_type === 'expense' && item.action === 'create') return 50;
  if (item.entity_type === 'store') return 55;
  if (item.action === 'delete') return 60;
  return 70;
}

/**
 * Rewrite all local products, visual signatures, and unsynced outbox items that
 * reference a negative offline category ID so they point at the real PostgreSQL ID.
 */
async function remapTempCategoryId(
  tempId: number,
  serverId: number,
  categoryName: string,
  remainingOutbox: OutboxItem[]
): Promise<void> {
  await db.transaction('rw', db.products, db.visualSignatures, db.outboxQueue, async () => {
    const affectedProducts = await db.products.where('category_id').equals(tempId).toArray();
    for (const p of affectedProducts) {
      await db.products.update(p.id, { category_id: serverId, category_name: categoryName });
    }

    const allSigs = await db.visualSignatures.toArray();
    for (const sig of allSigs) {
      if (Number(sig.category_id) === tempId) {
        await db.visualSignatures.update(sig.id, { category_id: serverId, category_name: categoryName });
      }
    }

    const remMap = new Map(remainingOutbox.map((o) => [o.id, o]));
    const unsyncedOutbox = await db.outboxQueue.where('status').anyOf(['pending', 'error']).toArray();
    for (const next of unsyncedOutbox) {
      let nextPayload: Record<string, any> | null = null;
      if (next.entity_type === 'product' && Number(next.payload?.category_id) === tempId) {
        nextPayload = { ...next.payload, category_id: serverId, category_name: categoryName };
      } else if (next.entity_type === 'category' && Number(next.payload?.id) === tempId) {
        nextPayload = { ...next.payload, id: serverId };
      }
      if (nextPayload) {
        await db.outboxQueue.update(next.id, { payload: nextPayload });
        const inMem = remMap.get(next.id);
        if (inMem) inMem.payload = nextPayload;
      }
    }
  });
}

/**
 * Rewrite all remaining pending/error outbox items, sales, movements, and visual
 * signatures that reference a negative offline product ID so they point at the real server ID.
 */
async function remapTempProductId(tempId: number, serverId: number, remainingOutbox: OutboxItem[]): Promise<void> {
  await db.transaction(
    'rw',
    db.outboxQueue,
    db.salesQueue,
    db.stockMovements,
    db.visualSignatures,
    db.proformas,
    async () => {
      const remMap = new Map(remainingOutbox.map((o) => [o.id, o]));
      const unsyncedOutbox = await db.outboxQueue.where('status').anyOf(['pending', 'error']).toArray();
      for (const next of unsyncedOutbox) {
        let nextPayload: Record<string, any> | null = null;
        if (next.entity_type === 'inventory' && Number(next.payload?.product_id) === tempId) {
          nextPayload = { ...next.payload, product_id: serverId };
        } else if (next.entity_type === 'product' && Number(next.payload?.id) === tempId) {
          nextPayload = { ...next.payload, id: serverId };
        } else if (next.entity_type === 'proforma' && Array.isArray(next.payload?.items)) {
          let changed = false;
          const items = next.payload.items.map((it: any) => {
            if (Number(it?.product_id) === tempId) {
              changed = true;
              return { ...it, product_id: serverId };
            }
            return it;
          });
          if (changed) nextPayload = { ...next.payload, items };
        }
        if (nextPayload) {
          await db.outboxQueue.update(next.id, { payload: nextPayload });
          const inMem = remMap.get(next.id);
          if (inMem) inMem.payload = nextPayload;
        }
      }

      const pendingSales = await db.salesQueue.where('status').anyOf(['pending', 'error']).toArray();
      for (const sale of pendingSales) {
        let changed = false;
        const nextItems = sale.items.map((line) => {
          if (Number(line.product_id) === tempId) {
            changed = true;
            return { ...line, product_id: serverId };
          }
          return line;
        });
        if (changed) {
          await db.salesQueue.update(sale.local_id, { items: nextItems });
        }
      }

      const movs = await db.stockMovements.where('product_id').equals(tempId).toArray();
      for (const m of movs) {
        await db.stockMovements.update(m.id, { product_id: serverId });
      }

      const sigs = await db.visualSignatures.where('product_id').equals(tempId).toArray();
      for (const s of sigs) {
        await db.visualSignatures.update(s.id, { product_id: serverId });
      }

      const proformas = await db.proformas.toArray();
      for (const p of proformas) {
        let changed = false;
        const nextItems = (p.items || []).map((it) => {
          if (Number(it.product_id) === tempId) {
            changed = true;
            return { ...it, product_id: serverId };
          }
          return it;
        });
        if (changed) await db.proformas.update(p.id, { items: nextItems });
      }
    }
  );
}

async function remapTempCustomerId(tempId: number, serverId: number, remainingOutbox: OutboxItem[]): Promise<void> {
  await db.transaction('rw', db.outboxQueue, async () => {
    const remMap = new Map(remainingOutbox.map((o) => [o.id, o]));
    const unsyncedOutbox = await db.outboxQueue.where('status').anyOf(['pending', 'error']).toArray();
    for (const next of unsyncedOutbox) {
      if (next.entity_type === 'customer' && Number(next.payload?.id) === tempId) {
        const nextPayload = { ...next.payload, id: serverId };
        await db.outboxQueue.update(next.id, { payload: nextPayload });
        const inMem = remMap.get(next.id);
        if (inMem) inMem.payload = nextPayload;
      }
    }
  });
}

async function remapTempDueId(tempId: number, serverId: number, remainingOutbox: OutboxItem[]): Promise<void> {
  await db.transaction('rw', db.outboxQueue, db.duePayments, async () => {
    const payments = await db.duePayments.where('due_id').equals(tempId).toArray();
    for (const p of payments) {
      await db.duePayments.update(p.id, { due_id: serverId });
    }

    const remMap = new Map(remainingOutbox.map((o) => [o.id, o]));
    const unsyncedOutbox = await db.outboxQueue.where('status').anyOf(['pending', 'error']).toArray();
    for (const next of unsyncedOutbox) {
      let nextPayload: Record<string, any> | null = null;
      if (next.entity_type === 'due' && Number(next.payload?.id) === tempId) {
        nextPayload = { ...next.payload, id: serverId };
      } else if (next.entity_type === 'due_payment' && Number(next.payload?.due_id) === tempId) {
        nextPayload = { ...next.payload, due_id: serverId };
      }
      if (nextPayload) {
        await db.outboxQueue.update(next.id, { payload: nextPayload });
        const inMem = remMap.get(next.id);
        if (inMem) inMem.payload = nextPayload;
      }
    }
  });
}

async function remapTempProformaId(tempId: number, serverId: number, remainingOutbox: OutboxItem[]): Promise<void> {
  await db.transaction('rw', db.outboxQueue, async () => {
    const remMap = new Map(remainingOutbox.map((o) => [o.id, o]));
    const unsyncedOutbox = await db.outboxQueue.where('status').anyOf(['pending', 'error']).toArray();
    for (const next of unsyncedOutbox) {
      if (next.entity_type === 'proforma' && Number(next.payload?.id) === tempId) {
        const nextPayload = { ...next.payload, id: serverId };
        await db.outboxQueue.update(next.id, { payload: nextPayload });
        const inMem = remMap.get(next.id);
        if (inMem) inMem.payload = nextPayload;
      }
    }
  });
}

/**
 * Push offline changes from outboxQueue (categories, suppliers, products, inventory adjustments,
 * customers, dues, due payments, proformas, expenses, store settings) in strict dependency order
 * with idempotency keys and temp-to-server ID remapping.
 */
export async function pushOutboxQueue(
  opts?: { force?: boolean }
): Promise<{ ok: boolean; synced: number; failed: number; authError?: boolean; error?: string }> {
  const force = Boolean(opts?.force);
  const allPending = await db.outboxQueue.where('status').equals('pending').sortBy('created_at');
  const pending = allPending
    .filter((item) => isRetryDue(item.next_retry_at, force))
    .sort((a, b) => outboxPriority(a) - outboxPriority(b) || a.created_at.localeCompare(b.created_at));

  if (pending.length === 0) return { ok: true, synced: 0, failed: 0 };

  const categoryIdMap = new Map<number, number>();
  const productIdMap = new Map<number, number>();
  const customerIdMap = new Map<number, number>();
  const dueIdMap = new Map<number, number>();
  const proformaIdMap = new Map<number, number>();

  let synced = 0;
  let failed = 0;
  let firstError: string | undefined;

  for (let idx = 0; idx < pending.length; idx++) {
    const item = pending[idx];
    const remaining = pending.slice(idx + 1);

    try {
      if (item.entity_type === 'category') {
        if (item.action === 'create') {
          const tempId = Number(item.payload?.id);
          const name = String(item.payload?.name || '').trim();
          if (name) {
            const res = await api.post<any>('/products/categories', { name });
            if (res?.id && tempId < 0) {
              const serverId = Number(res.id);
              const serverName = String(res.name || name);
              categoryIdMap.set(tempId, serverId);
              await db.categories.delete(tempId);
              await db.categories.put({ id: serverId, name: serverName });
              await remapTempCategoryId(tempId, serverId, serverName, remaining);
            }
          }
        } else if (item.action === 'update') {
          const rawId = Number(item.payload?.id);
          const resolvedId = categoryIdMap.get(rawId) ?? rawId;
          if (!resolvedId || resolvedId <= 0) {
            throw new Error('Waiting for offline category creation to sync before renaming');
          }
          await api.put(`/products/categories/${resolvedId}`, { name: item.payload?.name });
        } else if (item.action === 'delete') {
          const rawId = Number(item.payload?.id);
          const resolvedId = categoryIdMap.get(rawId) ?? rawId;
          if (resolvedId <= 0) {
            const hasPendingCreate = await db.outboxQueue
              .where('status')
              .anyOf(['pending', 'error'])
              .filter((o) => o.entity_type === 'category' && o.action === 'create' && Number(o.payload?.id) === rawId)
              .count();
            if (hasPendingCreate > 0) {
              throw new Error('Waiting for offline category creation to sync before deleting');
            }
          } else {
            await api.del(`/products/categories/${resolvedId}`);
          }
        }
      } else if (item.entity_type === 'supplier') {
        if (item.action === 'create') {
          const tempId = Number(item.payload?.id);
          const res = await api.post<any>('/purchasing/suppliers', {
            name: item.payload?.name,
            phone: item.payload?.phone || null,
            email: item.payload?.email || null,
            lead_time_days: item.payload?.lead_time_days ?? 3,
            local_id: item.payload?.local_id || item.id,
          });
          if (res?.id && tempId < 0) {
            const existing = await db.suppliers.get(tempId);
            if (existing) {
              await db.suppliers.delete(tempId);
              await db.suppliers.put({ ...existing, id: Number(res.id) });
            }
          }
        }
      } else if (item.entity_type === 'product') {
        // Resolve negative category_id if it was synced earlier or seeded locally
        let resolvedCatId =
          item.payload?.category_id != null
            ? categoryIdMap.get(Number(item.payload.category_id)) ?? Number(item.payload.category_id)
            : null;
        if (resolvedCatId != null && resolvedCatId < 0) {
          const localCat = await db.categories.get(resolvedCatId);
          const catName = (localCat?.name || item.payload?.category_name || '').trim();
          if (catName) {
            const createdCat = await api.post<any>('/products/categories', { name: catName });
            if (createdCat?.id) {
              const serverCatId = Number(createdCat.id);
              categoryIdMap.set(resolvedCatId, serverCatId);
              await db.categories.delete(resolvedCatId);
              await db.categories.put({ id: serverCatId, name: String(createdCat.name || catName) });
              await remapTempCategoryId(resolvedCatId, serverCatId, String(createdCat.name || catName), remaining);
              resolvedCatId = serverCatId;
            }
          } else {
            resolvedCatId = null;
          }
        }

        if (item.action === 'create') {
          const tempId = Number(item.payload?.id);
          const { id: _ignoredTempId, ...restPayload } = item.payload || {};
          const payloadWithKey = {
            ...restPayload,
            category_id: resolvedCatId,
            local_id: item.payload?.local_id || item.id,
          };
          const res = await api.post<any>('/products', payloadWithKey);
          if (res?.id && Number(res.id) > 0 && tempId < 0) {
            productIdMap.set(tempId, Number(res.id));
            const existing = await db.products.get(tempId);
            if (existing) {
              await db.products.delete(tempId);
              await db.products.put({ ...existing, id: Number(res.id), category_id: resolvedCatId });
            }
            await remapTempProductId(tempId, Number(res.id), remaining);
          }
        } else if (item.action === 'update') {
          const rawId = Number(item.payload?.id);
          const resolvedId = productIdMap.get(rawId) ?? rawId;
          if (!resolvedId || resolvedId <= 0) {
            throw new Error('Waiting for offline product creation to sync before updating');
          }
          if (item.payload?._imageOnly) {
            await api.patch(`/products/${resolvedId}/image`, { image_url: item.payload.image_url });
          } else {
            await api.put(`/products/${resolvedId}`, {
              ...item.payload,
              id: resolvedId,
              ...(item.payload?.category_id !== undefined ? { category_id: resolvedCatId } : {}),
            });
          }
        } else if (item.action === 'delete') {
          const rawId = Number(item.payload?.id);
          const resolvedId = productIdMap.get(rawId) ?? rawId;
          if (resolvedId <= 0) {
            const hasPendingCreate = await db.outboxQueue
              .where('status')
              .anyOf(['pending', 'error'])
              .filter((o) => o.entity_type === 'product' && o.action === 'create' && Number(o.payload?.id) === rawId)
              .count();
            if (hasPendingCreate > 0) {
              throw new Error('Waiting for offline product creation to sync before deleting');
            }
          } else {
            await api.del(`/products/${resolvedId}`);
          }
        }
      } else if (item.entity_type === 'inventory') {
        const rawId = Number(item.payload?.product_id);
        const mappedId = productIdMap.get(rawId);
        let resolvedId = mappedId ?? rawId;
        if (resolvedId <= 0) {
          // Try matching by stored product local_id in Dexie in case an earlier cycle created it
          const localUid = item.payload?.local_id;
          if (localUid) {
            const matched = await db.products.filter((p) => p.local_id === localUid && p.id > 0).first();
            if (matched) resolvedId = matched.id;
          }
        }
        if (!resolvedId || resolvedId <= 0) {
          throw new Error('Waiting for offline product creation to sync before adjusting stock');
        }
        const movType = ['restock', 'damage', 'loss', 'return', 'adjustment'].includes(item.payload?.type)
          ? item.payload.type
          : 'adjustment';
        const rawDelta = Number(item.payload?.delta) || 0;
        if (rawDelta !== 0) {
          await api.post('/inventory/adjust', {
            product_id: resolvedId,
            type: movType,
            quantity: movType === 'adjustment' ? rawDelta : Math.abs(rawDelta),
            note: item.payload.reason || 'Offline adjustment',
            local_id: item.payload?.movement_local_id || item.id,
          });
        }
      } else if (item.entity_type === 'customer') {
        if (item.action === 'create') {
          const tempId = Number(item.payload?.id);
          const { id: _ignoredTempId, ...restPayload } = item.payload || {};
          const payloadWithKey = {
            ...restPayload,
            local_id: item.payload?.local_id || item.id,
          };
          const res = await api.post<any>('/customers', payloadWithKey);
          if (res?.id && Number(res.id) > 0 && tempId < 0) {
            customerIdMap.set(tempId, Number(res.id));
            const existing = await db.customers.get(tempId);
            if (existing) {
              await db.customers.delete(tempId);
              await db.customers.put({ ...existing, id: Number(res.id) });
            }
            await remapTempCustomerId(tempId, Number(res.id), remaining);
          }
        } else if (item.action === 'update') {
          const rawId = Number(item.payload?.id);
          const resolvedId = customerIdMap.get(rawId) ?? rawId;
          if (!resolvedId || resolvedId <= 0) {
            throw new Error('Waiting for offline customer creation to sync before updating');
          }
          if (item.payload?._loyaltyRedeem) {
            await api.post(`/customers/${resolvedId}/loyalty`, {
              type: 'redeem',
              points: Number(item.payload._loyaltyRedeem),
              local_id: item.payload?.local_id || item.id,
            });
          } else {
            await api.put(`/customers/${resolvedId}`, { ...item.payload, id: resolvedId });
          }
        }
      } else if (item.entity_type === 'expense') {
        if (item.action === 'create') {
          const { id: _ignoredTempId, ...restPayload } = item.payload || {};
          const payloadWithKey = {
            ...restPayload,
            local_id: item.payload?.local_id || item.id,
          };
          const res = await api.post<any>('/expenses', payloadWithKey);
          if (res?.id && Number(res.id) > 0 && Number(item.payload?.id) < 0) {
            const existing = await db.expenses.get(Number(item.payload.id));
            if (existing) {
              await db.expenses.delete(Number(item.payload.id));
              await db.expenses.put({ ...existing, id: Number(res.id) });
            }
          }
        } else if (item.action === 'delete') {
          const rawId = Number(item.payload?.id);
          if (rawId > 0) {
            await api.del(`/expenses/${rawId}`);
          }
        }
      } else if (item.entity_type === 'due') {
        if (item.action === 'create') {
          const tempId = Number(item.payload?.id);
          const res = await api.post<any>('/dues', {
            local_id: item.payload?.local_id || item.id,
            due_type: item.payload?.due_type,
            party_name: item.payload?.party_name,
            party_phone: item.payload?.party_phone || null,
            reference: item.payload?.reference || null,
            total_amount: item.payload?.total_amount,
            amount_paid: item.payload?.amount_paid || 0,
            due_date: item.payload?.due_date || null,
            note: item.payload?.note || null,
            payment_method: item.payload?.payment_method || 'cash',
          });
          if (res?.id && tempId < 0) {
            const serverId = Number(res.id);
            dueIdMap.set(tempId, serverId);
            const existing = await db.dues.get(tempId);
            if (existing) {
              await db.dues.delete(tempId);
              await db.dues.put({ ...existing, id: serverId });
            }
            await remapTempDueId(tempId, serverId, remaining);
          }
        } else if (item.action === 'delete') {
          const rawId = Number(item.payload?.id);
          const resolvedId = dueIdMap.get(rawId) ?? rawId;
          if (resolvedId <= 0) {
            const hasPendingCreate = await db.outboxQueue
              .where('status')
              .anyOf(['pending', 'error'])
              .filter((o) => o.entity_type === 'due' && o.action === 'create' && Number(o.payload?.id) === rawId)
              .count();
            if (hasPendingCreate > 0) {
              throw new Error('Waiting for offline due creation to sync before cancelling');
            }
          } else {
            await api.del(`/dues/${resolvedId}`);
          }
        }
      } else if (item.entity_type === 'due_payment') {
        const rawDueId = Number(item.payload?.due_id);
        let resolvedDueId = dueIdMap.get(rawDueId) ?? rawDueId;
        if (resolvedDueId <= 0 && item.payload?.due_local_id) {
          const matched = await db.dues.filter((d) => d.local_id === item.payload.due_local_id && d.id > 0).first();
          if (matched) resolvedDueId = matched.id;
        }
        if (!resolvedDueId || resolvedDueId <= 0) {
          throw new Error('Waiting for offline due creation to sync before recording payment');
        }
        await api.post(`/dues/${resolvedDueId}/payments`, {
          amount: item.payload?.amount,
          payment_method: item.payload?.payment_method || 'cash',
          reference: item.payload?.reference || null,
          note: item.payload?.note || null,
          local_id: item.payload?.local_id || item.id,
        });
      } else if (item.entity_type === 'proforma') {
        if (item.action === 'create') {
          const tempId = Number(item.payload?.id);
          const res = await api.post<any>('/proformas', {
            local_id: item.payload?.local_id || item.id,
            proforma_number: item.payload?.proforma_number,
            customer_name: item.payload?.customer_name || null,
            customer_phone: item.payload?.customer_phone || null,
            valid_until: item.payload?.valid_until || undefined,
            discount: item.payload?.discount || 0,
            note: item.payload?.note || null,
            items: (item.payload?.items || []).map((it: any) => ({
              ...it,
              product_id: it.product_id ? productIdMap.get(Number(it.product_id)) ?? Number(it.product_id) : null,
            })),
          });
          if (res?.id && tempId < 0) {
            const serverId = Number(res.id);
            proformaIdMap.set(tempId, serverId);
            const existing = await db.proformas.get(tempId);
            if (existing) {
              await db.proformas.delete(tempId);
              await db.proformas.put({ ...existing, id: serverId });
            }
            await remapTempProformaId(tempId, serverId, remaining);
          }
        } else if (item.action === 'update') {
          const rawId = Number(item.payload?.id);
          const resolvedId = proformaIdMap.get(rawId) ?? rawId;
          if (!resolvedId || resolvedId <= 0) {
            throw new Error('Waiting for offline proforma creation to sync before updating');
          }
          await api.put(`/proformas/${resolvedId}`, {
            customer_name: item.payload?.customer_name || null,
            customer_phone: item.payload?.customer_phone || null,
            valid_until: item.payload?.valid_until || undefined,
            discount: item.payload?.discount || 0,
            note: item.payload?.note || null,
            items: (item.payload?.items || []).map((it: any) => ({
              ...it,
              product_id: it.product_id ? productIdMap.get(Number(it.product_id)) ?? Number(it.product_id) : null,
            })),
          });
        } else if (item.action === 'convert') {
          const rawId = Number(item.payload?.id);
          const resolvedId = proformaIdMap.get(rawId) ?? rawId;
          if (resolvedId <= 0) {
            const hasPendingCreate = await db.outboxQueue
              .where('status')
              .anyOf(['pending', 'error'])
              .filter((o) => o.entity_type === 'proforma' && o.action === 'create' && Number(o.payload?.id) === rawId)
              .count();
            if (hasPendingCreate > 0) {
              throw new Error('Waiting for offline proforma creation to sync before marking converted');
            }
          } else {
            await api.post(`/proformas/${resolvedId}/mark-converted`, {
              sale_local_id: item.payload?.sale_local_id || null,
            });
          }
        } else if (item.action === 'delete') {
          const rawId = Number(item.payload?.id);
          const resolvedId = proformaIdMap.get(rawId) ?? rawId;
          if (resolvedId <= 0) {
            const hasPendingCreate = await db.outboxQueue
              .where('status')
              .anyOf(['pending', 'error'])
              .filter((o) => o.entity_type === 'proforma' && o.action === 'create' && Number(o.payload?.id) === rawId)
              .count();
            if (hasPendingCreate > 0) {
              throw new Error('Waiting for offline proforma creation to sync before deleting');
            }
          } else {
            await api.del(`/proformas/${resolvedId}`);
          }
        }
      } else if (item.entity_type === 'store' && item.action === 'update') {
        await api.put('/auth/store', item.payload);
      }

      await db.outboxQueue.update(item.id, {
        status: 'synced',
        last_error: null,
        next_retry_at: null,
      });
      synced++;
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 401) {
        return {
          ok: false,
          synced,
          failed: failed + 1,
          authError: true,
          error: err.message || 'Authentication required to sync offline changes',
        };
      }
      failed++;
      const errMsg = err?.message || 'Outbox item push failed';
      if (!firstError) firstError = errMsg;
      const nextAttempts = (item.attempts || 0) + 1;
      const shouldPark = isPermanentHttpError(err) || nextAttempts >= MAX_OUTBOX_ATTEMPTS;
      await db.outboxQueue.update(item.id, {
        status: shouldPark ? 'error' : 'pending',
        attempts: nextAttempts,
        last_error: errMsg,
        next_retry_at: shouldPark ? null : computeBackoffIso(nextAttempts),
      });
    }
  }
  return { ok: failed === 0, synced, failed, error: firstError };
}

async function pruneOldSyncedRecords() {
  const cutoff = new Date(Date.now() - KEEP_SYNCED_DAYS * 86400000).toISOString();
  await Promise.all([
    db.salesQueue.where('status').equals('synced').and((s) => s.created_at < cutoff).delete(),
    db.outboxQueue.where('status').equals('synced').and((o) => o.created_at < cutoff).delete(),
  ]);
}

let activeSyncPromise: Promise<void> | null = null;

async function executeSyncCycle(opts?: { force?: boolean }): Promise<void> {
  const online = await isServerReachable();
  emit({ online });
  setConnectionState({
    hubReachable: online,
    state: online ? 'ONLINE' : (typeof navigator !== 'undefined' && navigator.onLine ? 'LOCAL_HUB_OFFLINE' : 'OFFLINE'),
    ...(online ? { lastConnectedAt: new Date().toISOString(), retryAttempt: 0 } : {}),
  });

  if (!online) {
    await refreshPendingCount();
    return;
  }

  // If the device only holds an offline synthetic token (and is not paired with a
  // Hub device token), pause background sync cleanly instead of hammering 401s.
  if (!hasRealAuthToken() && !getDeviceToken()) {
    await refreshPendingCount();
    emit({
      authRequired: true,
      lastError: 'Sign in while connected to the Store Hub to sync offline changes.',
    });
    return;
  }

  emit({ syncing: true, authRequired: false });
  const syncStart = Date.now();

  await track(MagidaEvent.SYNC_STARTED, {}).catch(() => {});

  try {
    // 1. Outbox FIRST so offline categories/products/customers get real server IDs and remap pending sales
    const pushOutbox = await pushOutboxQueue(opts).catch((err: any) => ({
      ok: false,
      synced: 0,
      failed: 1,
      authError: err instanceof ApiError && err.status === 401,
      error: err?.message || 'Outbox sync failed',
    }));

    if (pushOutbox.authError) {
      await refreshPendingCount();
      emit({ authRequired: true, lastError: pushOutbox.error || 'Sign in required to sync' });
      return;
    }

    // 2. Sales SECOND with remapped product_ids
    const pushSales = await pushQueuedSales(opts);

    if (pushSales.authError) {
      await refreshPendingCount();
      emit({ authRequired: true, lastError: pushSales.error || 'Sign in required to sync' });
      return;
    }

    // 3. Safe non-clobbering catalog pull
    const pull = await pullCatalog();
    await refreshPendingCount();

    const syncDuration = Date.now() - syncStart;

    // Secondary tasks — non-blocking
    flushTelemetryQueue().catch(() => {});
    syncRemoteControl().catch(() => {});
    syncBroadcastCampaigns().catch(() => {});

    if (pushOutbox.ok && pushSales.ok && pull.ok) {
      await pruneOldSyncedRecords();
      emit({ lastSyncedAt: new Date().toISOString(), lastError: null, authRequired: false });

      await track(MagidaEvent.SYNC_COMPLETED, {
        sales_pushed: pushSales.synced,
        outbox_pushed: pushOutbox.synced,
        duration_ms: syncDuration,
      }).catch(() => {});
      await trackSyncDuration(syncDuration, {
        sales_pushed: pushSales.synced,
        outbox_pushed: pushOutbox.synced,
        ok: true,
      }).catch(() => {});
    } else {
      const err = pushOutbox.error || pushSales.error || pull.error || 'Sync did not complete';
      emit({ lastError: err });
      await track(MagidaEvent.SYNC_FAILED, {
        error: err,
        duration_ms: syncDuration,
        phase: !pushOutbox.ok ? 'push_outbox' : !pushSales.ok ? 'push_sales' : 'pull_catalog',
      }).catch(() => {});
    }
  } catch (err: any) {
    const msg = err?.message || 'Sync failed';
    emit({ lastError: msg });
    await track(MagidaEvent.SYNC_FAILED, {
      error: msg,
      duration_ms: Date.now() - syncStart,
      phase: 'unknown',
    }).catch(() => {});
  } finally {
    emit({ syncing: false });
  }
}

/**
 * One full cycle: push outbox catalog/inventory changes strictly BEFORE sales
 * so newly created offline products resolve to real server IDs, then refresh
 * the catalog safely without clobbering any unsynced local edits.
 * Concurrency lock is acquired synchronously BEFORE the reachability probe.
 */
export function runSync(opts?: { force?: boolean }): Promise<void> {
  if (activeSyncPromise) return activeSyncPromise;
  activeSyncPromise = executeSyncCycle(opts).finally(() => {
    activeSyncPromise = null;
  });
  return activeSyncPromise;
}

/** True while a sync cycle is running (live sync uses it to avoid missing a change). */
export function isSyncInFlight(): boolean {
  return activeSyncPromise !== null;
}

let intervalHandle: ReturnType<typeof setInterval> | null = null;
let started = false;

function handleOnline() {
  // Never claim online optimistically before verifying the Store Hub `/health` JSON
  void runSync();
}
function handleOffline() {
  // Browser offline does not guarantee a LAN Hub is unreachable — verify via runSync
  void runSync();
}
function handleVisibility() {
  if (document.visibilityState === 'visible') void runSync();
}

/** Start background sync. Idempotent — calling it twice does not double up. */
export function startAutoSync() {
  if (started) return;
  started = true;

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  document.addEventListener('visibilitychange', handleVisibility);

  void runSync();
  intervalHandle = setInterval(() => void runSync(), SYNC_INTERVAL_MS);
}

export function stopAutoSync() {
  if (!started) return;
  started = false;
  window.removeEventListener('online', handleOnline);
  window.removeEventListener('offline', handleOffline);
  document.removeEventListener('visibilitychange', handleVisibility);
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = null;
}

export { ApiError };
