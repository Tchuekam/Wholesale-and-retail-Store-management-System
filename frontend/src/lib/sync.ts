import { db, setMeta, setJsonMeta, META, type Product, type QueuedSale, type OutboxItem } from '../db/dexie';
import { api, isServerReachable, ApiError } from './api';
import { flushTelemetryQueue, track } from './telemetry';
import { syncRemoteControl } from './remoteControl';
import { syncBroadcastCampaigns } from './broadcasts';
import { cacheStaffList } from './offlineAuth';
import { MagidaEvent } from './analytics/events';
import { trackSyncDuration } from './analytics/perfTracker';

type SyncListener = (status: SyncStatus) => void;

export interface SyncStatus {
  online: boolean;
  syncing: boolean;
  pendingCount: number;
  /** Sales and outbox operations that have failed to push at least once. */
  stuckCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
}

/** Sales are pushed in chunks so a long offline stretch never sends one huge body. */
const PUSH_BATCH_SIZE = 50;
/** Synced sales older than this are pruned so the device stays fast. */
const KEEP_SYNCED_DAYS = 90;
const SYNC_INTERVAL_MS = 30_000;

let listeners: SyncListener[] = [];
let currentStatus: SyncStatus = {
  online: navigator.onLine,
  syncing: false,
  pendingCount: 0,
  stuckCount: 0,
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
    const [pendingSales, pendingOutbox] = await Promise.all([
      db.salesQueue.where('status').equals('pending').toArray(),
      db.outboxQueue.where('status').equals('pending').toArray(),
    ]);

    const totalPending = pendingSales.length + pendingOutbox.length;
    const stuckCount =
      pendingSales.filter((s) => (s.attempts ?? 0) > 0).length +
      pendingOutbox.filter((o) => (o.attempts ?? 0) > 0).length;

    emit({
      pendingCount: totalPending,
      stuckCount,
    });
  } catch {}
}

/**
 * Server stock counts do not know about sales this device has made but not yet
 * pushed. Re-apply those quantities locally so the seller sees a count that
 * matches the shelf, and so we never sell stock we have already sold.
 */
async function applyPendingSalesToLocalStock() {
  const pending = await db.salesQueue.where('status').equals('pending').toArray();
  if (pending.length === 0) return;

  const soldByProduct = new Map<number, number>();
  for (const sale of pending) {
    for (const item of sale.items) {
      if (item.product_id == null) continue;
      soldByProduct.set(item.product_id, (soldByProduct.get(item.product_id) ?? 0) + item.quantity);
    }
  }

  await db.transaction('rw', db.products, async () => {
    for (const [productId, quantity] of soldByProduct) {
      const product = await db.products.get(productId);
      if (!product) continue;
      await db.products.update(productId, {
        stock_quantity: Math.max(0, Number(product.stock_quantity) - quantity),
      });
    }
  });
}

/** Pull the catalog, store profile, permissions and staff list into local storage. */
export async function pullCatalog(): Promise<{ ok: boolean; error?: string }> {
  try {
    const [data, staffRes] = await Promise.all([
      api.get<{
        products: Product[];
        categories: { id: number; name: string }[];
        store: unknown;
        permissions: { max_discount_percent: number };
        synced_at: string;
      }>('/sync/catalog'),
      api.get<{ staff: any[] }>('/devices/staff-list').catch(() => ({ staff: [] })),
    ]);

    // A malformed catalog (missing/!array `products`) must never reach the
    // clear-and-replace below, or a single bad response would wipe the shelf.
    // Treat it as a failed pull and keep whatever is already on the device.
    if (!data || !Array.isArray(data.products) || !Array.isArray(data.categories)) {
      return { ok: false, error: 'The catalog response was not in the expected format.' };
    }

    // Keep any locally created products that haven't been pushed to the server yet
    const localPendingProducts = await db.products.filter((p) => p.id < 0).toArray();

    await db.transaction('rw', db.products, db.categories, async () => {
      await db.products.clear();
      await db.products.bulkPut(
        data.products.map((p) => ({
          ...p,
          price: Number(p.price),
          cost: Number(p.cost),
          stock_quantity: Number(p.stock_quantity),
          low_stock_threshold: Number(p.low_stock_threshold),
        }))
      );
      // Re-insert local offline-created products so they aren't lost
      if (localPendingProducts.length > 0) {
        await db.products.bulkPut(localPendingProducts);
      }

      await db.categories.clear();
      await db.categories.bulkPut(data.categories);
    });

    // Must happen after the catalog overwrite, or unsynced sales would silently
    // reappear on the shelf.
    await applyPendingSalesToLocalStock();

    if (data.store) await setJsonMeta(META.storeProfile, data.store);
    if (data.permissions) await setJsonMeta(META.permissions, data.permissions);
    if (staffRes?.staff?.length) await cacheStaffList(staffRes.staff);
    await setMeta(META.lastCatalogPull, data.synced_at);
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Could not refresh the catalog' };
  }
}

async function pushBatch(batch: QueuedSale[]): Promise<{ ok: boolean; synced: number; error?: string }> {
  try {
    const res = await api.post<{
      results: { local_id: string; status: string; server_id?: number; error?: string }[];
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
          created_at: s.created_at,
          items: s.items,
        })),
      },
      { timeout: 45_000 }
    );

    let synced = 0;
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
          });
          synced++;
        } else {
          // Stays pending on purpose. A rejected sale is money that changed
          // hands — it must keep trying rather than be quietly written off.
          await db.salesQueue.update(sale.local_id, {
            attempts: (sale.attempts ?? 0) + 1,
            last_error: result.error || 'Server rejected this sale',
          });
        }
      }
    });

    return { ok: true, synced };
  } catch (err: any) {
    // Connection-level failure: nothing was acknowledged, so nothing changes
    // locally and the whole batch is retried on the next cycle.
    return { ok: false, synced: 0, error: err?.message || 'Could not send sales' };
  }
}

/** Push every queued sale. Safe to call repeatedly — the server is idempotent. */
export async function pushQueuedSales(): Promise<{ ok: boolean; synced: number; error?: string }> {
  const pending = await db.salesQueue.where('status').equals('pending').sortBy('created_at');
  if (pending.length === 0) return { ok: true, synced: 0 };

  let synced = 0;
  for (let i = 0; i < pending.length; i += PUSH_BATCH_SIZE) {
    const result = await pushBatch(pending.slice(i, i + PUSH_BATCH_SIZE));
    synced += result.synced;
    if (!result.ok) return { ok: false, synced, error: result.error };
  }
  return { ok: true, synced };
}

/**
 * Push offline changes from outboxQueue (products, inventory adjustments, customers, expenses).
 */
export async function pushOutboxQueue(): Promise<{ ok: boolean; synced: number }> {
  const pending = await db.outboxQueue.where('status').equals('pending').sortBy('created_at');
  if (pending.length === 0) return { ok: true, synced: 0 };

  let synced = 0;
  for (const item of pending) {
    try {
      if (item.entity_type === 'product') {
        if (item.action === 'create') {
          const res = await api.post<any>('/products', item.payload);
          if (res?.id && item.payload.id < 0) {
            const existing = await db.products.get(item.payload.id);
            if (existing) {
              await db.products.delete(item.payload.id);
              await db.products.put({ ...existing, id: res.id });
            }
          }
        } else if (item.action === 'update') {
          await api.put(`/products/${item.payload.id}`, item.payload);
        } else if (item.action === 'delete') {
          await api.del(`/products/${item.payload.id}`);
        }
      } else if (item.entity_type === 'inventory') {
        const prodId = Number(item.payload.product_id);
        const currentProd = await db.products.get(prodId);
        const resolvedId = currentProd?.id && currentProd.id > 0 ? currentProd.id : prodId;
        if (resolvedId > 0) {
          await api.post('/inventory/adjust', {
            product_id: resolvedId,
            type: 'adjustment',
            quantity: item.payload.delta,
            note: item.payload.reason || 'Offline adjustment',
          });
        }
      } else if (item.entity_type === 'customer') {
        if (item.action === 'create') {
          const res = await api.post<any>('/customers', item.payload);
          if (res?.id && item.payload.id < 0) {
            const existing = await db.customers.get(item.payload.id);
            if (existing) {
              await db.customers.delete(item.payload.id);
              await db.customers.put({ ...existing, id: res.id });
            }
          }
        } else if (item.action === 'update') {
          await api.put(`/customers/${item.payload.id}`, item.payload);
        }
      } else if (item.entity_type === 'expense') {
        if (item.action === 'create') {
          const res = await api.post<any>('/expenses', item.payload);
          if (res?.id && item.payload.id < 0) {
            const existing = await db.expenses.get(item.payload.id);
            if (existing) {
              await db.expenses.delete(item.payload.id);
              await db.expenses.put({ ...existing, id: res.id });
            }
          }
        }
      }

      await db.outboxQueue.update(item.id, {
        status: 'synced',
        last_error: null,
      });
      synced++;
    } catch (err: any) {
      await db.outboxQueue.update(item.id, {
        attempts: (item.attempts || 0) + 1,
        last_error: err?.message || 'Outbox item push failed',
      });
    }
  }
  return { ok: true, synced };
}

async function pruneOldSyncedRecords() {
  const cutoff = new Date(Date.now() - KEEP_SYNCED_DAYS * 86400000).toISOString();
  await Promise.all([
    db.salesQueue.where('status').equals('synced').and((s) => s.created_at < cutoff).delete(),
    db.outboxQueue.where('status').equals('synced').and((o) => o.created_at < cutoff).delete(),
  ]);
}

let syncing = false;

/**
 * One full cycle: push local sales and outbox operations first so nothing can be
 * lost, then refresh the catalog.
 */
export async function runSync(): Promise<void> {
  if (syncing) return;

  const online = await isServerReachable();
  emit({ online });
  if (!online) {
    await refreshPendingCount();
    return;
  }

  syncing = true;
  emit({ syncing: true });
  const syncStart = Date.now();

  await track(MagidaEvent.SYNC_STARTED, {}).catch(() => {});

  try {
    const [pushSales, pushOutbox] = await Promise.all([
      pushQueuedSales(),
      pushOutboxQueue().catch(() => ({ ok: false, synced: 0 })),
    ]);

    const pull = await pullCatalog();
    await refreshPendingCount();

    const syncDuration = Date.now() - syncStart;

    // Secondary tasks — non-blocking
    flushTelemetryQueue().catch(() => {});
    syncRemoteControl().catch(() => {});
    syncBroadcastCampaigns().catch(() => {});

    if (pushSales.ok && pull.ok) {
      await pruneOldSyncedRecords();
      emit({ lastSyncedAt: new Date().toISOString(), lastError: null });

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
      const err = pushSales.error || pull.error || 'Sync did not complete';
      emit({ lastError: err });
      await track(MagidaEvent.SYNC_FAILED, {
        error: err,
        duration_ms: syncDuration,
        phase: !pushSales.ok ? 'push_sales' : 'pull_catalog',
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
    syncing = false;
    emit({ syncing: false });
  }
}

let intervalHandle: ReturnType<typeof setInterval> | null = null;
let started = false;

function handleOnline() {
  emit({ online: true });
  runSync();
}
function handleOffline() {
  emit({ online: false });
}
function handleVisibility() {
  if (document.visibilityState === 'visible') runSync();
}

/** Start background sync. Idempotent — calling it twice does not double up. */
export function startAutoSync() {
  if (started) return;
  started = true;

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  document.addEventListener('visibilitychange', handleVisibility);

  runSync();
  intervalHandle = setInterval(runSync, SYNC_INTERVAL_MS);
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
