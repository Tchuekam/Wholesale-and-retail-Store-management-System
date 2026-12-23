import {
  db,
  type Product,
  type Category,
  type Customer,
  type Expense,
  type OutboxItem,
  type LocalStockMovement,
  type LocalProforma,
  type LocalProformaItem,
  type LocalDue,
  type LocalDuePayment,
  type LocalSupplier,
  type PaymentMethod,
  type QueuedSaleItem,
  generateUuid,
  getDeviceId,
  nextReceiptNumber,
  nextProformaNumber,
} from '../db/dexie';

/**
 * Generates strictly unique temporary negative IDs for locally created entities
 * so rapid creations within the same millisecond never collide or overwrite each other.
 */
let lastGeneratedLocalId = 0;
function nextLocalId(): number {
  const candidate = -Math.max(1, Math.floor(Date.now() % 1000000000));
  lastGeneratedLocalId = candidate < lastGeneratedLocalId ? candidate : lastGeneratedLocalId - 1;
  return lastGeneratedLocalId;
}

// ---------------------------------------------------------------------------
// OUTBOX CHANGE NOTIFIER (keeps SyncIndicator badge updated immediately)
// ---------------------------------------------------------------------------

type OutboxChangeListener = () => void;
const outboxChangeListeners = new Set<OutboxChangeListener>();

export function registerOutboxChangeListener(listener: OutboxChangeListener): () => void {
  outboxChangeListeners.add(listener);
  return () => outboxChangeListeners.delete(listener);
}

function notifyOutboxChanged() {
  for (const listener of outboxChangeListeners) {
    try {
      listener();
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// OUTBOX QUEUE
// ---------------------------------------------------------------------------

export async function queueOutboxAction(
  entity_type: OutboxItem['entity_type'],
  action: OutboxItem['action'],
  payload: Record<string, any>
): Promise<OutboxItem> {
  const item: OutboxItem = {
    id: generateUuid(),
    entity_type,
    action,
    payload,
    status: 'pending',
    created_at: new Date().toISOString(),
    attempts: 0,
  };
  await db.outboxQueue.add(item);
  notifyOutboxChanged();
  return item;
}

export async function getPendingOutboxItems(): Promise<OutboxItem[]> {
  return db.outboxQueue.where('status').equals('pending').sortBy('created_at');
}

// ---------------------------------------------------------------------------
// CATEGORIES
// ---------------------------------------------------------------------------

export async function getOfflineCategories(): Promise<Category[]> {
  const all = await db.categories.toArray();
  return all.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}

export async function saveOfflineCategory(rawName: string): Promise<Category> {
  const trimmed = rawName.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!trimmed) throw new Error('Category name is required');

  const existingAll = await db.categories.toArray();
  const match = existingAll.find((c) => c.name.trim().toLowerCase() === trimmed.toLowerCase());
  if (match) return match;

  const category: Category = {
    id: nextLocalId(),
    name: trimmed,
  };
  await db.categories.put(category);
  await queueOutboxAction('category', 'create', {
    id: category.id,
    name: category.name,
  });
  return category;
}

export async function renameOfflineCategory(id: number, rawName: string): Promise<Category> {
  const trimmed = rawName.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!trimmed) throw new Error('Category name is required');

  const existing = await db.categories.get(id);
  if (!existing) throw new Error('Category not found');

  const updated: Category = { id, name: trimmed };
  await db.categories.put(updated);

  // Update cached category_name on local products
  const affected = await db.products.where('category_id').equals(id).toArray();
  if (affected.length > 0) {
    await db.products.bulkPut(affected.map((p) => ({ ...p, category_name: trimmed })));
  }

  if (id < 0) {
    // Update the pending create outbox entry in place if still unsynced
    const pendingCreate = await db.outboxQueue
      .where('status')
      .anyOf(['pending', 'error'])
      .filter((o) => o.entity_type === 'category' && o.action === 'create' && Number(o.payload?.id) === id)
      .first();
    if (pendingCreate) {
      await db.outboxQueue.update(pendingCreate.id, { payload: { ...pendingCreate.payload, name: trimmed } });
      notifyOutboxChanged();
      return updated;
    }
  }

  await queueOutboxAction('category', 'update', { id, name: trimmed });
  return updated;
}

export async function deleteOfflineCategory(id: number): Promise<void> {
  await db.categories.delete(id);
  const affected = await db.products.where('category_id').equals(id).toArray();
  if (affected.length > 0) {
    await db.products.bulkPut(affected.map((p) => ({ ...p, category_id: null, category_name: null })));
  }

  if (id < 0) {
    const pending = await db.outboxQueue
      .where('status')
      .anyOf(['pending', 'error'])
      .filter((o) => o.entity_type === 'category' && Number(o.payload?.id) === id)
      .toArray();
    if (pending.length > 0) {
      await db.outboxQueue.bulkDelete(pending.map((o) => o.id));
      notifyOutboxChanged();
    }
    return;
  }

  await queueOutboxAction('category', 'delete', { id });
}

export async function cacheOnlineCategories(serverCategories: Category[]): Promise<void> {
  if (!Array.isArray(serverCategories)) return;
  const localNeg = await db.categories.filter((c) => c.id < 0).toArray();
  const serverNames = new Set(serverCategories.map((c) => c.name.trim().toLowerCase()));
  const keepLocal = localNeg.filter((c) => !serverNames.has(c.name.trim().toLowerCase()));
  await db.transaction('rw', db.categories, async () => {
    await db.categories.clear();
    if (serverCategories.length > 0) {
      await db.categories.bulkPut(serverCategories.map((c) => ({ id: Number(c.id), name: String(c.name) })));
    }
    if (keepLocal.length > 0) {
      await db.categories.bulkPut(keepLocal);
    }
  });
}

// ---------------------------------------------------------------------------
// PRODUCTS & STOCK
// ---------------------------------------------------------------------------

export async function getOfflineProducts(options?: { includeInactive?: boolean }): Promise<Product[]> {
  const all = await db.products.toArray();
  const filtered = options?.includeInactive ? all : all.filter((p) => p.active !== false);
  return filtered.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}

export async function cacheOnlineProducts(serverProducts: Product[]): Promise<void> {
  if (!Array.isArray(serverProducts)) return;
  await db.transaction('rw', db.products, db.outboxQueue, db.salesQueue, async () => {
    const [localNeg, pendingOutbox, unsyncedSales] = await Promise.all([
      db.products.filter((p) => p.id < 0).toArray(),
      db.outboxQueue.where('status').anyOf(['pending', 'error']).toArray(),
      db.salesQueue.where('status').anyOf(['pending', 'error']).toArray(),
    ]);

    const dirtyIds = new Set<number>();
    const deletedIds = new Set<number>();
    for (const item of pendingOutbox) {
      if (item.entity_type === 'product') {
        const pid = Number(item.payload?.id);
        if (pid > 0) {
          if (item.action === 'delete') deletedIds.add(pid);
          else dirtyIds.add(pid);
        }
      } else if (item.entity_type === 'inventory') {
        const pid = Number(item.payload?.product_id);
        if (pid > 0) dirtyIds.add(pid);
      }
    }

    const soldByProduct = new Map<number, number>();
    for (const sale of unsyncedSales) {
      for (const line of sale.items || []) {
        if (line.product_id != null && line.product_id > 0) {
          soldByProduct.set(line.product_id, (soldByProduct.get(line.product_id) ?? 0) + Number(line.quantity || 0));
        }
      }
    }

    const dirtyRows =
      dirtyIds.size > 0
        ? (await db.products.bulkGet(Array.from(dirtyIds))).filter((p): p is Product => Boolean(p))
        : [];
    const dirtyMap = new Map(dirtyRows.map((p) => [p.id, p]));

    const merged = serverProducts
      .filter((p) => p && Number(p.id) > 0 && !deletedIds.has(Number(p.id)))
      .map((p) => {
        const pid = Number(p.id);
        const dirty = dirtyMap.get(pid);
        if (dirty) return dirty;
        const serverStock = Number(p.stock_quantity) || 0;
        const pendingSold = soldByProduct.get(pid) ?? 0;
        return {
          ...p,
          id: pid,
          local_id: p.local_id || `srv-${pid}`,
          category_id: p.category_id != null ? Number(p.category_id) : null,
          price: Number(p.price) || 0,
          min_price: p.min_price != null ? Number(p.min_price) : Number(p.price) || 0,
          cost: p.cost == null ? 0 : Number(p.cost) || 0,
          stock_quantity: Math.max(0, serverStock - pendingSold),
          low_stock_threshold: Number(p.low_stock_threshold ?? 5) || 0,
          active: p.active !== false,
        };
      });
    if (merged.length > 0) await db.products.bulkPut(merged);
    if (localNeg.length > 0) await db.products.bulkPut(localNeg);
  });
}

async function resolveCategoryFields(
  categoryId: number | null | undefined,
  categoryName: string | null | undefined
): Promise<{ category_id: number | null; category_name: string | null }> {
  // Explicit category_id provided (positive server ID or negative local ID)
  if (categoryId != null && Number.isFinite(Number(categoryId)) && Number(categoryId) !== 0) {
    const idNum = Number(categoryId);
    const cat = await db.categories.get(idNum);
    if (cat) {
      return { category_id: cat.id, category_name: cat.name };
    }
    return {
      category_id: idNum,
      category_name: categoryName?.trim() || null,
    };
  }

  // No category_id, but a category_name was provided (e.g. CSV import, Digitalizer, VisualCounter)
  const cleanName = categoryName?.trim();
  if (cleanName) {
    const cat = await saveOfflineCategory(cleanName);
    return { category_id: cat.id, category_name: cat.name };
  }

  return { category_id: null, category_name: null };
}

export async function saveOfflineProduct(
  data: Partial<Product> & { name: string; price: number }
): Promise<Product> {
  const now = new Date().toISOString();
  let product: Product;

  const existing = data.id ? await db.products.get(data.id) : undefined;

  // Determine whether caller passed category info (including explicit null to clear)
  const hasCategoryInput = data.category_id !== undefined || data.category_name !== undefined;
  const resolvedCat = hasCategoryInput
    ? await resolveCategoryFields(data.category_id, data.category_name)
    : existing
      ? { category_id: existing.category_id ?? null, category_name: existing.category_name ?? null }
      : { category_id: null, category_name: null };

  if (existing) {
    const stockProvided = data.stock_quantity !== undefined && data.stock_quantity !== null;
    const prevStock = Number(existing.stock_quantity ?? 0);
    const nextStock = stockProvided ? Number(data.stock_quantity) : prevStock;

    product = {
      ...existing,
      ...data,
      name: data.name.trim(),
      sku: data.sku !== undefined ? data.sku?.trim() || null : existing.sku,
      barcode: data.barcode !== undefined ? data.barcode?.trim() || null : existing.barcode,
      supplier: data.supplier !== undefined ? data.supplier?.trim() || null : existing.supplier,
      category_id: resolvedCat.category_id,
      category_name: resolvedCat.category_name,
      price: Number(data.price),
      cost: Number(data.cost ?? existing.cost ?? 0),
      min_price: Number(data.min_price ?? Math.min(existing.min_price ?? Number(data.price), Number(data.price))),
      stock_quantity: nextStock,
      low_stock_threshold: Number(data.low_stock_threshold ?? existing.low_stock_threshold ?? 5),
      updated_at: now,
    };
    await db.products.put(product);

    // Record local stock movement if quantity was edited
    if (stockProvided && nextStock !== prevStock) {
      await db.stockMovements.put({
        id: nextLocalId(),
        local_id: generateUuid(),
        product_id: product.id,
        product_name: product.name,
        unit: product.unit || 'pcs',
        type: 'adjustment',
        quantity: nextStock - prevStock,
        balance_after: nextStock,
        note: 'Corrected while editing the product',
        created_by_name: null,
        created_at: now,
      });
    }

    // Omit stock_quantity from outbox payload when the user didn't change it so
    // syncing an offline metadata edit never overwrites concurrent stock changes.
    const outboxPayload: Record<string, any> = { ...product };
    if (!stockProvided || nextStock === prevStock) {
      delete outboxPayload.stock_quantity;
    }
    await queueOutboxAction('product', 'update', outboxPayload);
  } else {
    const id = data.id || nextLocalId();
    const localId = data.local_id || generateUuid();
    const openingStock = Math.max(0, Number(data.stock_quantity ?? 0));
    product = {
      id,
      local_id: localId,
      name: data.name.trim(),
      sku: data.sku?.trim() || null,
      barcode: data.barcode?.trim() || null,
      category_id: resolvedCat.category_id,
      category_name: resolvedCat.category_name,
      price: Number(data.price),
      min_price: Number(data.min_price ?? data.price),
      cost: Number(data.cost ?? 0),
      stock_quantity: openingStock,
      unit: data.unit?.trim() || 'pcs',
      low_stock_threshold: Number(data.low_stock_threshold ?? 5),
      supplier: data.supplier?.trim() || null,
      image_url: data.image_url || null,
      active: data.active !== false,
      updated_at: now,
    };
    await db.products.put(product);

    if (openingStock > 0) {
      await db.stockMovements.put({
        id: nextLocalId(),
        local_id: generateUuid(),
        product_id: product.id,
        product_name: product.name,
        unit: product.unit || 'pcs',
        type: 'initial',
        quantity: openingStock,
        balance_after: openingStock,
        note: 'Opening stock',
        created_by_name: null,
        created_at: now,
      });
    }

    await queueOutboxAction('product', 'create', product);
  }

  return product;
}

export async function saveOfflineProductImage(productId: number, imageUrl: string): Promise<void> {
  const existing = await db.products.get(productId);
  if (!existing) throw new Error('Product not found');
  await db.products.update(productId, {
    image_url: imageUrl,
    updated_at: new Date().toISOString(),
  });
  await queueOutboxAction('product', 'update', {
    id: productId,
    local_id: existing.local_id,
    image_url: imageUrl,
    _imageOnly: true,
  });
}

export async function deleteOfflineProduct(id: number): Promise<void> {
  const existing = await db.products.get(id);
  if (!existing) return;

  // For locally created unsynced products, remove cleanly and drop their pending
  // outbox entries so we never push a dead create + delete pair to the server.
  if (id < 0) {
    await db.products.delete(id);
    const pending = await db.outboxQueue
      .where('status')
      .anyOf(['pending', 'error'])
      .filter(
        (o) =>
          (o.entity_type === 'product' && Number(o.payload?.id) === id) ||
          (o.entity_type === 'inventory' && Number(o.payload?.product_id) === id)
      )
      .toArray();
    if (pending.length > 0) {
      await db.outboxQueue.bulkDelete(pending.map((o) => o.id));
      notifyOutboxChanged();
    }
    return;
  }

  // Soft delete locally
  await db.products.update(id, { active: false, updated_at: new Date().toISOString() });
  await queueOutboxAction('product', 'delete', { id, local_id: existing.local_id });
}

export async function adjustOfflineStock(
  productId: number,
  delta: number,
  reason: string,
  movementType: 'restock' | 'damage' | 'loss' | 'adjustment' | 'return' = 'adjustment',
  actorName?: string | null
): Promise<number> {
  const product = await db.products.get(productId);
  if (!product) throw new Error('Product not found');

  const now = new Date().toISOString();
  const newStock = Math.max(0, Number(product.stock_quantity) + delta);
  await db.products.update(productId, {
    stock_quantity: newStock,
    updated_at: now,
  });

  const movementLocalId = generateUuid();
  await db.stockMovements.put({
    id: nextLocalId(),
    local_id: movementLocalId,
    product_id: productId,
    product_name: product.name,
    unit: product.unit || 'pcs',
    type: movementType,
    quantity: delta,
    balance_after: newStock,
    note: reason || null,
    created_by_name: actorName || null,
    created_at: now,
  });

  await queueOutboxAction('inventory', 'update', {
    product_id: productId,
    local_id: product.local_id,
    movement_local_id: movementLocalId,
    type: movementType,
    delta,
    new_stock: newStock,
    reason,
    created_at: now,
  });

  return newStock;
}

export async function cacheOnlineStockMovements(rows: any[]): Promise<void> {
  if (!Array.isArray(rows)) return;
  const localNeg = await db.stockMovements.filter((m) => m.id < 0).toArray();
  await db.transaction('rw', db.stockMovements, async () => {
    await db.stockMovements.clear();
    const mapped: LocalStockMovement[] = rows
      .filter((r) => r && Number(r.id) > 0)
      .map((r) => ({
        id: Number(r.id),
        local_id: r.local_id || `srv-mov-${r.id}`,
        product_id: Number(r.product_id),
        product_name: String(r.product_name || ''),
        unit: String(r.unit || 'pcs'),
        type: String(r.type || 'adjustment'),
        quantity: Number(r.quantity) || 0,
        balance_after: r.balance_after != null ? Number(r.balance_after) : null,
        note: r.note || null,
        created_by_name: r.created_by_name || null,
        created_at: r.created_at || new Date().toISOString(),
      }));
    if (mapped.length > 0) await db.stockMovements.bulkPut(mapped);
    if (localNeg.length > 0) await db.stockMovements.bulkPut(localNeg);
  });
}

export async function getOfflineStockMovements(typeFilter = 'all'): Promise<
  {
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
  }[]
> {
  const [storedMovements, allSales, allProducts] = await Promise.all([
    db.stockMovements.toArray(),
    db.salesQueue.toArray(),
    db.products.toArray(),
  ]);

  const prodUnitMap = new Map(allProducts.map((p) => [p.id, p.unit || 'pcs']));

  const combined = storedMovements.map((m) => ({
    id: m.id,
    type: m.type,
    quantity: String(m.quantity),
    note: m.note,
    created_at: m.created_at,
    balance_after: m.balance_after != null ? String(m.balance_after) : null,
    product_id: m.product_id,
    product_name: m.product_name,
    unit: m.unit || prodUnitMap.get(m.product_id) || 'pcs',
    created_by_name: m.created_by_name,
  }));

  // Also synthesize local sale movements for unsynced sales (or when no server sale movements exist)
  const existingSaleNotes = new Set(
    storedMovements.filter((m) => m.type === 'sale' && m.note).map((m) => m.note as string)
  );
  let syntheticId = -900000;
  for (const sale of allSales) {
    const note = `Sale ${sale.receipt_number || sale.local_id.slice(0, 8)}`;
    if (existingSaleNotes.has(note)) continue;
    for (const item of sale.items || []) {
      syntheticId -= 1;
      combined.push({
        id: syntheticId,
        type: 'sale',
        quantity: String(-Math.abs(Number(item.quantity) || 0)),
        note,
        created_at: sale.created_at,
        balance_after: null,
        product_id: item.product_id ?? 0,
        product_name: item.product_name,
        unit: item.product_id ? prodUnitMap.get(item.product_id) || 'pcs' : 'pcs',
        created_by_name: sale.seller_name || null,
      });
    }
  }

  const filtered = typeFilter && typeFilter !== 'all' ? combined.filter((m) => m.type === typeFilter) : combined;
  return filtered.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')).slice(0, 200);
}

// ---------------------------------------------------------------------------
// CUSTOMERS
// ---------------------------------------------------------------------------

export async function getOfflineCustomers(): Promise<Customer[]> {
  return db.customers.toArray();
}

export async function cacheOnlineCustomers(serverCustomers: any[]): Promise<void> {
  if (!Array.isArray(serverCustomers)) return;
  const localNeg = await db.customers.filter((c) => c.id < 0).toArray();
  await db.transaction('rw', db.customers, async () => {
    const mapped: Customer[] = serverCustomers
      .filter((c) => c && Number(c.id) > 0)
      .map((c) => ({
        id: Number(c.id),
        local_id: c.local_id || `srv-cust-${c.id}`,
        name: String(c.name || ''),
        phone: c.phone || null,
        email: c.email || null,
        total_spent: Number(c.total_spent) || 0,
        visit_count: Number(c.visit_count) || 0,
        loyalty_points: Number(c.loyalty_points) || 0,
        created_at: c.last_purchase_at || c.created_at || new Date().toISOString(),
      }));
    if (mapped.length > 0) await db.customers.bulkPut(mapped);
    if (localNeg.length > 0) await db.customers.bulkPut(localNeg);
  });
}

export async function saveOfflineCustomer(data: Partial<Customer> & { name?: string; phone?: string | null }): Promise<Customer> {
  const now = new Date().toISOString();
  let customer: Customer;
  const trimmedName = (data.name ?? '').trim();
  const trimmedPhone = data.phone?.trim() || null;

  if (data.id && (await db.customers.get(data.id))) {
    const existing = (await db.customers.get(data.id))!;
    customer = {
      ...existing,
      ...data,
      name: trimmedName || existing.name,
      phone: data.phone !== undefined ? trimmedPhone : existing.phone || null,
      email: data.email !== undefined ? data.email?.trim() || null : existing.email || null,
    };
    await db.customers.put(customer);
    await queueOutboxAction('customer', 'update', customer);
  } else {
    const id = data.id || nextLocalId();
    customer = {
      id,
      local_id: data.local_id || generateUuid(),
      name: trimmedName,
      phone: trimmedPhone,
      email: data.email?.trim() || null,
      total_spent: Number(data.total_spent || 0),
      visit_count: Number(data.visit_count || 0),
      loyalty_points: Number(data.loyalty_points || 0),
      created_at: now,
    };
    await db.customers.put(customer);
    await queueOutboxAction('customer', 'create', customer);
  }

  return customer;
}

export async function getOfflineCustomerDetail(id: number): Promise<any | null> {
  const cust = await db.customers.get(id);
  if (!cust) return null;

  const allSales = await db.salesQueue.toArray();
  const normPhone = (cust.phone || '').replace(/\s+/g, '').toLowerCase();
  const normName = (cust.name || '').trim().toLowerCase();

  const matchingSales = allSales
    .filter((s) => {
      if (normPhone && s.customer_phone && s.customer_phone.replace(/\s+/g, '').toLowerCase() === normPhone) return true;
      if (normName && s.customer_name && s.customer_name.trim().toLowerCase() === normName) return true;
      return false;
    })
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));

  const favMap = new Map<string, { product_name: string; units: number; spent: number }>();
  let localSpent = 0;
  for (const s of matchingSales) {
    localSpent += Number(s.total) || 0;
    for (const it of s.items || []) {
      const cur = favMap.get(it.product_name) || { product_name: it.product_name, units: 0, spent: 0 };
      cur.units += Number(it.quantity) || 0;
      cur.spent += Number(it.subtotal) || 0;
      favMap.set(it.product_name, cur);
    }
  }

  return {
    ...cust,
    total_spent: Math.max(Number(cust.total_spent) || 0, localSpent),
    visit_count: Math.max(Number(cust.visit_count) || 0, matchingSales.length),
    loyalty_points: Number(cust.loyalty_points) || 0,
    favourite_products: Array.from(favMap.values())
      .sort((a, b) => b.spent - a.spent)
      .slice(0, 8),
    sales: matchingSales.slice(0, 25).map((s) => ({
      id: s.server_id || s.local_id,
      receipt_number: s.receipt_number,
      total: s.total,
      discount: s.discount,
      payment_method: s.payment_method,
      created_at: s.created_at,
      item_count: (s.items || []).length,
    })),
  };
}

export async function redeemOfflineCustomerPoints(id: number, points: number): Promise<Customer> {
  const existing = await db.customers.get(id);
  if (!existing) throw new Error('Customer not found');
  const current = Number(existing.loyalty_points) || 0;
  const amount = Math.abs(Number(points) || 0);
  if (amount <= 0) throw new Error('Points must be greater than 0');
  if (amount > current) throw new Error(`Only ${current} points available`);

  const updated: Customer = {
    ...existing,
    loyalty_points: current - amount,
  };
  await db.customers.put(updated);
  await queueOutboxAction('customer', 'update', {
    id,
    local_id: existing.local_id,
    _loyaltyRedeem: amount,
  });
  return updated;
}

// ---------------------------------------------------------------------------
// EXPENSES
// ---------------------------------------------------------------------------

export async function getOfflineExpenses(): Promise<Expense[]> {
  return db.expenses.orderBy('created_at').reverse().toArray();
}

export async function cacheOnlineExpenses(rows: any[]): Promise<void> {
  if (!Array.isArray(rows)) return;
  const localNeg = await db.expenses.filter((e) => e.id < 0).toArray();
  const mapped: Expense[] = rows
    .filter((r) => r && Number(r.id) > 0)
    .map((r) => ({
      id: Number(r.id),
      local_id: r.local_id || `srv-exp-${r.id}`,
      category: String(r.category || 'General'),
      amount: Number(r.amount) || 0,
      description: r.description || null,
      seller_id: Number(r.seller_id) || 0,
      created_at: r.created_at || new Date().toISOString(),
    }));
  await db.transaction('rw', db.expenses, async () => {
    if (mapped.length > 0) await db.expenses.bulkPut(mapped);
    if (localNeg.length > 0) await db.expenses.bulkPut(localNeg);
  });
}

export async function recordOfflineExpense(data: {
  local_id?: string;
  category: string;
  amount: number;
  description?: string | null;
  seller_id?: number;
  created_at?: string;
}): Promise<Expense> {
  const expense: Expense = {
    id: nextLocalId(),
    local_id: data.local_id || generateUuid(),
    category: data.category.trim(),
    amount: Number(data.amount),
    description: data.description?.trim() || null,
    seller_id: data.seller_id ?? 0,
    created_at: data.created_at || new Date().toISOString(),
  };

  await db.expenses.add(expense);
  await queueOutboxAction('expense', 'create', expense);
  return expense;
}

export async function deleteOfflineExpense(exp: { id?: number | string; local_id?: string }): Promise<void> {
  const numId = Number(exp.id);
  const localId = exp.local_id ? String(exp.local_id) : '';

  if (Number.isFinite(numId) && numId !== 0) {
    await db.expenses.delete(numId);
  }
  if (localId) {
    await db.expenses.where('local_id').equals(localId).delete();
  }

  if (Number.isFinite(numId) && numId < 0) {
    // Cancel unsynced create outbox entry so deleted offline expense never resurrects
    const pending = await db.outboxQueue
      .where('status')
      .anyOf(['pending', 'error'])
      .filter(
        (o) =>
          o.entity_type === 'expense' &&
          o.action === 'create' &&
          (Number(o.payload?.id) === numId || (localId !== '' && o.payload?.local_id === localId))
      )
      .toArray();
    if (pending.length > 0) {
      await db.outboxQueue.bulkDelete(pending.map((o) => o.id));
      notifyOutboxChanged();
    }
    return;
  }

  if (Number.isFinite(numId) && numId > 0) {
    await queueOutboxAction('expense', 'delete', { id: numId, local_id: localId || null });
  }
}

// ---------------------------------------------------------------------------
// OFFLINE DASHBOARD, SALES HISTORY & REPORTS
// ---------------------------------------------------------------------------

export interface OfflineDashboardMetrics {
  todaySalesTotal: number;
  todaySalesCount: number;
  todayDiscountTotal: number;
  todayGrossProfit: number;
  todayNetProfit: number;
  todayProfit: number;
  todayExpensesTotal: number;
  todayUnitsSold: number;
  pendingSyncCount: number;
  lowStockCount: number;
  outOfStockCount: number;
  totalProductsCount: number;
  inventoryCostValue: number;
  inventoryRetailValue: number;
  lowStockProducts: { id: number; name: string; stock_quantity: string; low_stock_threshold: string; unit: string }[];
  salesByPayment: Record<string, { revenue: number; count: number }>;
  bySellerToday: { seller_name: string; sales_count: string; revenue: string }[];
  topSellingProducts: { name: string; quantity: number; revenue: number }[];
  hourlySales: { slot: number; label: string; revenue: number; sales_count: number }[];
  recentSales: any[];
}

function toLocalYmd(isoOrDate: string | Date): string {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (!Number.isFinite(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function bucketForDate(ymd: string, group: 'day' | 'week' | 'month'): string {
  if (!ymd) return '';
  if (group === 'month') return `${ymd.slice(0, 7)}-01`;
  if (group === 'week') {
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const dow = dt.getDay();
    const diff = dow === 0 ? -6 : 1 - dow; // Monday start
    dt.setDate(dt.getDate() + diff);
    return toLocalYmd(dt);
  }
  return ymd;
}

export async function getOfflineDashboardMetrics(): Promise<OfflineDashboardMetrics> {
  const today = toLocalYmd(new Date());

  const [allSales, allProducts, allExpenses] = await Promise.all([
    db.salesQueue.toArray(),
    db.products.toArray(),
    db.expenses.toArray(),
  ]);

  const todaySales = allSales.filter((s) => s?.created_at && toLocalYmd(s.created_at) === today);
  const todayExpenses = allExpenses.filter((e) => e?.created_at && toLocalYmd(e.created_at) === today);

  let todaySalesTotal = 0;
  let todayDiscountTotal = 0;
  let todayCost = 0;
  let todayUnitsSold = 0;
  const salesByPayment: Record<string, { revenue: number; count: number }> = {};
  const bySellerMap = new Map<string, { seller_name: string; sales_count: number; revenue: number }>();
  const productSalesMap = new Map<string, { name: string; quantity: number; revenue: number }>();
  const hourlyBuckets = Array.from({ length: 12 }, (_, slot) => ({
    slot,
    label: `${String(slot * 2).padStart(2, '0')}h`,
    revenue: 0,
    sales_count: 0,
  }));

  for (const sale of todaySales) {
    const saleTotal = Number(sale.total) || 0;
    todaySalesTotal += saleTotal;
    todayDiscountTotal += Number(sale.discount) || 0;

    const method = sale.payment_method || 'cash';
    if (!salesByPayment[method]) salesByPayment[method] = { revenue: 0, count: 0 };
    salesByPayment[method].revenue += saleTotal;
    salesByPayment[method].count += 1;

    const sellerName = sale.seller_name || 'Seller';
    const sellerRow = bySellerMap.get(sellerName) || { seller_name: sellerName, sales_count: 0, revenue: 0 };
    sellerRow.sales_count += 1;
    sellerRow.revenue += saleTotal;
    bySellerMap.set(sellerName, sellerRow);

    const createdDate = new Date(sale.created_at);
    if (Number.isFinite(createdDate.getTime())) {
      const slot = Math.max(0, Math.min(11, Math.floor(createdDate.getHours() / 2)));
      hourlyBuckets[slot].revenue += saleTotal;
      hourlyBuckets[slot].sales_count += 1;
    }

    for (const item of sale.items || []) {
      const qty = Number(item.quantity) || 0;
      todayUnitsSold += qty;
      todayCost += (Number(item.cost_price) || 0) * qty;
      const key = item.product_name || 'Item';
      const curr = productSalesMap.get(key) || { name: key, quantity: 0, revenue: 0 };
      curr.quantity += qty;
      curr.revenue += Number(item.subtotal) || 0;
      productSalesMap.set(key, curr);
    }
  }

  const todayExpensesTotal = todayExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const todayGrossProfit = todaySalesTotal - todayCost;
  const todayNetProfit = todayGrossProfit - todayExpensesTotal;
  const todayProfit = Math.max(0, todayNetProfit);

  const activeProducts = allProducts.filter((p) => p.active !== false);
  let inventoryCostValue = 0;
  let inventoryRetailValue = 0;
  const lowStockProducts: { id: number; name: string; stock_quantity: string; low_stock_threshold: string; unit: string }[] = [];
  let outOfStockCount = 0;

  for (const p of activeProducts) {
    const qty = Number(p.stock_quantity) || 0;
    const threshold = Number(p.low_stock_threshold || 5);
    inventoryCostValue += qty * (Number(p.cost) || 0);
    inventoryRetailValue += qty * (Number(p.price) || 0);
    if (qty <= 0) outOfStockCount++;
    if (qty <= threshold) {
      lowStockProducts.push({
        id: p.id,
        name: p.name,
        stock_quantity: String(qty),
        low_stock_threshold: String(threshold),
        unit: p.unit || 'pcs',
      });
    }
  }
  lowStockProducts.sort((a, b) => Number(a.stock_quantity) - Number(b.stock_quantity));

  const topSellingProducts = Array.from(productSalesMap.values())
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 5);

  const bySellerToday = Array.from(bySellerMap.values())
    .sort((a, b) => b.revenue - a.revenue)
    .map((s) => ({
      seller_name: s.seller_name,
      sales_count: String(s.sales_count),
      revenue: String(s.revenue),
    }));

  const pendingSales = allSales.filter((s) => s.status !== 'synced');
  const pendingOutbox = await db.outboxQueue.where('status').anyOf(['pending', 'error']).count();

  return {
    todaySalesTotal,
    todaySalesCount: todaySales.length,
    todayDiscountTotal,
    todayGrossProfit,
    todayNetProfit,
    todayProfit,
    todayExpensesTotal,
    todayUnitsSold,
    pendingSyncCount: pendingSales.length + pendingOutbox,
    lowStockCount: lowStockProducts.filter((p) => Number(p.stock_quantity) > 0).length,
    outOfStockCount,
    totalProductsCount: activeProducts.length,
    inventoryCostValue,
    inventoryRetailValue,
    lowStockProducts: lowStockProducts.slice(0, 20),
    salesByPayment,
    bySellerToday,
    topSellingProducts,
    hourlySales: hourlyBuckets,
    recentSales: todaySales.slice(-10).reverse(),
  };
}

/**
 * Returns local unsynced sales made today on this device that are NOT yet on
 * the Hub, so an online Dashboard can display accurate live totals immediately
 * after checkout before background sync finishes.
 */
export async function getUnsyncedTodaySales(knownServerLocalIds: Set<string> = new Set()) {
  const today = toLocalYmd(new Date());
  const unsynced = await db.salesQueue.where('status').anyOf(['pending', 'error']).toArray();
  return unsynced.filter(
    (s) => s?.created_at && toLocalYmd(s.created_at) === today && !knownServerLocalIds.has(s.local_id)
  );
}

export async function getOfflineSalesList(params: {
  from?: string;
  to?: string;
  sellerId?: string;
  paymentMethod?: string;
  q?: string;
  limit?: number;
  offset?: number;
}) {
  const all = await db.salesQueue.orderBy('created_at').reverse().toArray();
  const q = (params.q || '').trim().toLowerCase();

  const filtered = all.filter((s) => {
    const ymd = toLocalYmd(s.created_at);
    if (params.from && ymd < params.from) return false;
    if (params.to && ymd > params.to) return false;
    if (params.sellerId && String(s.seller_id) !== String(params.sellerId)) return false;
    if (params.paymentMethod && s.payment_method !== params.paymentMethod) return false;
    if (q) {
      const hay = [
        s.receipt_number,
        s.customer_name,
        s.customer_phone,
        s.payment_reference,
        s.seller_name,
        ...(s.items || []).map((i) => i.product_name),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const revenue = filtered.reduce((sum, s) => sum + (Number(s.total) || 0), 0);
  const limit = params.limit ?? 25;
  const offset = params.offset ?? 0;

  const page = filtered.slice(offset, offset + limit).map((s, idx) => ({
    id: s.server_id ?? -(offset + idx + 1),
    local_id: s.local_id,
    receipt_number: s.receipt_number || s.local_id.slice(0, 8).toUpperCase(),
    subtotal: String(s.subtotal ?? s.total),
    discount: String(s.discount ?? 0),
    total: String(s.total),
    payment_method: s.payment_method || 'cash',
    amount_paid: String(s.amount_paid ?? s.total),
    payment_reference: s.payment_reference ?? null,
    status: s.status === 'synced' ? 'completed' : 'pending',
    created_at: s.created_at,
    synced_at: s.synced_at || s.created_at,
    seller_id: s.seller_id,
    seller_name: s.seller_name || 'Seller',
    customer_name: s.customer_name || null,
    customer_phone: s.customer_phone || null,
    item_count: String((s.items || []).length),
    discount_over_limit: false,
  }));

  return {
    sales: page,
    total: filtered.length,
    revenue,
  };
}

export async function getOfflineSaleDetail(idOrLocalId: number | string) {
  let sale = typeof idOrLocalId === 'string' ? await db.salesQueue.get(idOrLocalId) : undefined;
  if (!sale && typeof idOrLocalId === 'number') {
    sale = await db.salesQueue.filter((s) => s.server_id === idOrLocalId).first();
  }
  if (!sale) return null;

  return {
    id: sale.server_id ?? 0,
    local_id: sale.local_id,
    receipt_number: sale.receipt_number || sale.local_id.slice(0, 8).toUpperCase(),
    subtotal: String(sale.subtotal ?? sale.total),
    discount: String(sale.discount ?? 0),
    total: String(sale.total),
    payment_method: sale.payment_method || 'cash',
    amount_paid: String(sale.amount_paid ?? sale.total),
    payment_reference: sale.payment_reference ?? null,
    status: sale.status === 'synced' ? 'completed' : 'pending',
    created_at: sale.created_at,
    synced_at: sale.synced_at || sale.created_at,
    seller_id: sale.seller_id,
    seller_name: sale.seller_name || 'Seller',
    customer_name: sale.customer_name || null,
    customer_phone: sale.customer_phone || null,
    item_count: String((sale.items || []).length),
    items: (sale.items || []).map((i) => ({
      product_id: i.product_id,
      product_name: i.product_name,
      category_name: i.category_name,
      quantity: String(i.quantity),
      unit_price: String(i.unit_price),
      cost_price: String(i.cost_price ?? 0),
      subtotal: String(i.subtotal),
    })),
  };
}

export async function getOfflineReportSummaryAndBreakdown(params: {
  from: string;
  to: string;
  group: 'day' | 'week' | 'month';
}) {
  const [allSales, allExpenses] = await Promise.all([db.salesQueue.toArray(), db.expenses.toArray()]);
  const sales = allSales.filter((s) => {
    const ymd = toLocalYmd(s.created_at);
    return ymd >= params.from && ymd <= params.to;
  });
  const expenses = allExpenses.filter((e) => {
    const ymd = toLocalYmd(e.created_at);
    return ymd >= params.from && ymd <= params.to;
  });

  const bucketMap = new Map<string, { bucket: string; sales_count: number; revenue: number; discount: number; profit: number }>();
  const bySeller = new Map<string, { seller_id: number; seller_name: string; sales_count: number; revenue: number; discount: number }>();
  const byProduct = new Map<string, { product_name: string; units_sold: number; revenue: number; profit: number }>();
  const byCategory = new Map<string, { category_name: string; units_sold: number; revenue: number }>();
  const byPayment = new Map<string, { payment_method: string; sales_count: number; revenue: number }>();

  let totalRevenue = 0;
  let totalDiscount = 0;
  let totalUnits = 0;
  let totalCost = 0;

  for (const s of sales) {
    const rev = Number(s.total) || 0;
    const disc = Number(s.discount) || 0;
    let saleCost = 0;
    for (const it of s.items || []) {
      const qty = Number(it.quantity) || 0;
      const sub = Number(it.subtotal) || 0;
      const cost = (Number(it.cost_price) || 0) * qty;
      saleCost += cost;
      totalUnits += qty;

      const pName = it.product_name || 'Item';
      const pCur = byProduct.get(pName) || { product_name: pName, units_sold: 0, revenue: 0, profit: 0 };
      pCur.units_sold += qty;
      pCur.revenue += sub;
      pCur.profit += sub - cost;
      byProduct.set(pName, pCur);

      const cName = it.category_name || 'Uncategorised';
      const cCur = byCategory.get(cName) || { category_name: cName, units_sold: 0, revenue: 0 };
      cCur.units_sold += qty;
      cCur.revenue += sub;
      byCategory.set(cName, cCur);
    }

    const saleGrossProfit = rev - saleCost;
    totalRevenue += rev;
    totalDiscount += disc;
    totalCost += saleCost;

    const bKey = bucketForDate(toLocalYmd(s.created_at), params.group);
    const bCur = bucketMap.get(bKey) || { bucket: bKey, sales_count: 0, revenue: 0, discount: 0, profit: 0 };
    bCur.sales_count += 1;
    bCur.revenue += rev;
    bCur.discount += disc;
    bCur.profit += saleGrossProfit;
    bucketMap.set(bKey, bCur);

    const sKey = `${s.seller_id}:${s.seller_name || 'Seller'}`;
    const sCur = bySeller.get(sKey) || {
      seller_id: s.seller_id || 0,
      seller_name: s.seller_name || 'Seller',
      sales_count: 0,
      revenue: 0,
      discount: 0,
    };
    sCur.sales_count += 1;
    sCur.revenue += rev;
    sCur.discount += disc;
    bySeller.set(sKey, sCur);

    const pm = s.payment_method || 'cash';
    const pmCur = byPayment.get(pm) || { payment_method: pm, sales_count: 0, revenue: 0 };
    pmCur.sales_count += 1;
    pmCur.revenue += rev;
    byPayment.set(pm, pmCur);
  }

  const totalExpenses = expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const grossProfit = totalRevenue - totalCost;
  const netProfit = grossProfit - totalExpenses;

  return {
    summary: {
      from: params.from,
      to: params.to,
      group: params.group,
      series: Array.from(bucketMap.values()).sort((a, b) => a.bucket.localeCompare(b.bucket)),
      totals: {
        sales_count: sales.length,
        revenue: totalRevenue,
        discount: totalDiscount,
        units_sold: totalUnits,
        cost_of_goods: totalCost,
        gross_profit: grossProfit,
        expenses: totalExpenses,
        net_profit: netProfit,
        profit: netProfit,
        average_sale: sales.length > 0 ? totalRevenue / sales.length : 0,
      },
    },
    breakdown: {
      by_seller: Array.from(bySeller.values())
        .sort((a, b) => b.revenue - a.revenue)
        .map((s) => ({
          seller_id: s.seller_id,
          seller_name: s.seller_name,
          sales_count: String(s.sales_count),
          revenue: String(s.revenue),
          discount: String(s.discount),
        })),
      by_product: Array.from(byProduct.values())
        .sort((a, b) => b.revenue - a.revenue)
        .map((p) => ({
          product_name: p.product_name,
          units_sold: String(p.units_sold),
          revenue: String(p.revenue),
          profit: String(p.profit),
        })),
      by_category: Array.from(byCategory.values())
        .sort((a, b) => b.revenue - a.revenue)
        .map((c) => ({
          category_name: c.category_name,
          units_sold: String(c.units_sold),
          revenue: String(c.revenue),
        })),
      by_payment_method: Array.from(byPayment.values())
        .sort((a, b) => b.revenue - a.revenue)
        .map((p) => ({
          payment_method: p.payment_method,
          sales_count: String(p.sales_count),
          revenue: String(p.revenue),
        })),
    },
  };
}

// ---------------------------------------------------------------------------
// PROFORMAS (OFFLINE QUOTES)
// ---------------------------------------------------------------------------

export async function cacheOnlineProformas(rows: any[]): Promise<void> {
  if (!Array.isArray(rows)) return;
  const localNeg = await db.proformas.filter((p) => p.id < 0).toArray();
  await db.transaction('rw', db.proformas, async () => {
    for (const r of rows) {
      if (!r || !(Number(r.id) > 0)) continue;
      const existing = await db.proformas.get(Number(r.id));
      await db.proformas.put({
        id: Number(r.id),
        local_id: r.local_id || existing?.local_id || `srv-pro-${r.id}`,
        proforma_number: String(r.proforma_number || ''),
        seller_id: Number(r.seller_id) || existing?.seller_id || 0,
        seller_name: String(r.seller_name || existing?.seller_name || ''),
        customer_name: r.customer_name || null,
        customer_phone: r.customer_phone || null,
        subtotal: Number(r.subtotal) || 0,
        discount: Number(r.discount) || 0,
        total: Number(r.total) || 0,
        valid_until: r.valid_until || null,
        note: r.note || null,
        status: r.status || 'open',
        converted_sale_id: r.converted_sale_id ?? null,
        items: Array.isArray(r.items) ? r.items : existing?.items || [],
        created_at: r.created_at || new Date().toISOString(),
        updated_at: r.updated_at || null,
      });
    }
    if (localNeg.length > 0) await db.proformas.bulkPut(localNeg);
  });
}

export async function getOfflineProformas(params?: { status?: string; q?: string }) {
  const all = await db.proformas.orderBy('created_at').reverse().toArray();
  const status = params?.status || 'all';
  const q = (params?.q || '').trim().toLowerCase();

  const filtered = all.filter((p) => {
    if (status !== 'all' && p.status !== status) return false;
    if (q) {
      const hay = [p.proforma_number, p.customer_name, p.customer_phone, p.note].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const total_amount = filtered.reduce((sum, p) => sum + (Number(p.total) || 0), 0);
  return {
    proformas: filtered.map((p) => ({
      ...p,
      subtotal: String(p.subtotal),
      discount: String(p.discount),
      total: String(p.total),
      item_count: String((p.items || []).length),
    })),
    total: filtered.length,
    total_amount,
  };
}

export async function getOfflineProformaDetail(id: number) {
  const p = await db.proformas.get(id);
  if (!p) return null;
  return {
    ...p,
    subtotal: String(p.subtotal),
    discount: String(p.discount),
    total: String(p.total),
    item_count: String((p.items || []).length),
    items: (p.items || []).map((i) => ({
      product_id: i.product_id ?? null,
      product_name: i.product_name,
      category_name: i.category_name ?? null,
      quantity: String(i.quantity),
      unit_price: String(i.unit_price),
      subtotal: String(i.subtotal),
    })),
  };
}

export async function saveOfflineProforma(data: {
  id?: number;
  local_id?: string;
  proforma_number?: string;
  seller_id?: number;
  seller_name?: string;
  customer_name?: string | null;
  customer_phone?: string | null;
  discount?: number;
  valid_until?: string | null;
  note?: string | null;
  items: LocalProformaItem[];
}): Promise<LocalProforma> {
  const now = new Date().toISOString();
  const items = (data.items || []).map((i) => {
    const qty = Math.max(0.01, Number(i.quantity) || 1);
    const price = Math.max(0, Number(i.unit_price) || 0);
    return {
      product_id: i.product_id ?? null,
      product_name: String(i.product_name || '').trim(),
      category_name: i.category_name ?? null,
      quantity: qty,
      unit_price: price,
      subtotal: Math.round(qty * price * 100) / 100,
    };
  });
  const subtotal = Math.round(items.reduce((s, i) => s + i.subtotal, 0) * 100) / 100;
  const discount = Math.min(Math.max(0, Number(data.discount) || 0), subtotal);
  const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);

  const existing = data.id ? await db.proformas.get(data.id) : undefined;
  if (existing) {
    const updated: LocalProforma = {
      ...existing,
      customer_name: data.customer_name?.trim() || null,
      customer_phone: data.customer_phone?.trim() || null,
      subtotal,
      discount,
      total,
      valid_until: data.valid_until ?? existing.valid_until,
      note: data.note?.trim() || null,
      items,
      updated_at: now,
    };
    await db.proformas.put(updated);
    await queueOutboxAction('proforma', 'update', updated);
    return updated;
  }

  const proformaNumber = data.proforma_number || (await nextProformaNumber());
  const created: LocalProforma = {
    id: nextLocalId(),
    local_id: data.local_id || generateUuid(),
    proforma_number: proformaNumber,
    seller_id: data.seller_id ?? 0,
    seller_name: data.seller_name || 'Staff',
    customer_name: data.customer_name?.trim() || null,
    customer_phone: data.customer_phone?.trim() || null,
    subtotal,
    discount,
    total,
    valid_until: data.valid_until || null,
    note: data.note?.trim() || null,
    status: 'open',
    items,
    created_at: now,
    updated_at: null,
  };
  await db.proformas.put(created);
  await queueOutboxAction('proforma', 'create', created);
  return created;
}

export async function deleteOfflineProforma(id: number): Promise<void> {
  await db.proformas.delete(id);
  if (id < 0) {
    const pending = await db.outboxQueue
      .where('status')
      .anyOf(['pending', 'error'])
      .filter((o) => o.entity_type === 'proforma' && Number(o.payload?.id) === id)
      .toArray();
    if (pending.length > 0) {
      await db.outboxQueue.bulkDelete(pending.map((o) => o.id));
      notifyOutboxChanged();
    }
    return;
  }
  await queueOutboxAction('proforma', 'delete', { id });
}

export async function convertOfflineProformaToSale(
  id: number,
  paymentMethod: PaymentMethod,
  actor?: { id?: number; name?: string }
): Promise<{ receipt_number: string }> {
  const proforma = await db.proformas.get(id);
  if (!proforma) throw new Error('Proforma not found');
  if (proforma.status !== 'open') throw new Error('Only open proformas can be converted');

  const [deviceId, receiptNumber] = await Promise.all([getDeviceId(), nextReceiptNumber()]);
  const now = new Date().toISOString();
  const saleLocalId = generateUuid();

  const saleItems: QueuedSaleItem[] = [];
  for (const line of proforma.items || []) {
    const prod = line.product_id ? await db.products.get(line.product_id) : undefined;
    saleItems.push({
      product_id: line.product_id ?? null,
      product_name: line.product_name,
      category_name: line.category_name ?? prod?.category_name ?? null,
      quantity: Number(line.quantity) || 1,
      unit_price: Number(line.unit_price) || 0,
      cost_price: Number(prod?.cost ?? 0),
      subtotal: Number(line.subtotal) || 0,
    });
  }

  await db.transaction('rw', db.salesQueue, db.products, db.proformas, async () => {
    await db.salesQueue.add({
      local_id: saleLocalId,
      receipt_number: receiptNumber,
      device_id: deviceId,
      seller_id: actor?.id ?? proforma.seller_id ?? 0,
      seller_name: actor?.name || proforma.seller_name || 'Staff',
      customer_name: proforma.customer_name || undefined,
      customer_phone: proforma.customer_phone || undefined,
      items: saleItems,
      subtotal: proforma.subtotal,
      discount: proforma.discount,
      total: proforma.total,
      payment_method: paymentMethod || 'cash',
      amount_paid: proforma.total,
      payment_reference: null,
      payment_verified: true,
      created_at: now,
      status: 'pending',
      attempts: 0,
    });

    for (const item of saleItems) {
      if (!item.product_id) continue;
      const prod = await db.products.get(item.product_id);
      if (prod) {
        await db.products.update(item.product_id, {
          stock_quantity: Math.max(0, Number(prod.stock_quantity) - item.quantity),
        });
      }
    }

    await db.proformas.update(id, { status: 'converted', updated_at: now });
  });

  // Mark server-backed proforma as converted (works for both sellers and managers,
  // preserving audit history instead of hard-deleting). For local-only quotes,
  // drop their pending create outbox items.
  if (id > 0) {
    await queueOutboxAction('proforma', 'convert', { id, sale_local_id: saleLocalId });
  } else {
    const pending = await db.outboxQueue
      .where('status')
      .anyOf(['pending', 'error'])
      .filter((o) => o.entity_type === 'proforma' && Number(o.payload?.id) === id)
      .toArray();
    if (pending.length > 0) {
      await db.outboxQueue.bulkDelete(pending.map((o) => o.id));
    }
  }
  notifyOutboxChanged();

  return { receipt_number: receiptNumber };
}

// ---------------------------------------------------------------------------
// DUES & PAYMENTS (OFFLINE LEDGER)
// ---------------------------------------------------------------------------

export async function cacheOnlineDues(rows: any[]): Promise<void> {
  if (!Array.isArray(rows)) return;
  const [localNeg, pendingOutbox] = await Promise.all([
    db.dues.filter((d) => d.id < 0).toArray(),
    db.outboxQueue.where('status').anyOf(['pending', 'error']).toArray(),
  ]);
  const dirtyDueIds = new Set<number>();
  const deletedDueIds = new Set<number>();
  for (const o of pendingOutbox) {
    if (o.entity_type === 'due') {
      const id = Number(o.payload?.id);
      if (id > 0) {
        if (o.action === 'delete') deletedDueIds.add(id);
        else dirtyDueIds.add(id);
      }
    } else if (o.entity_type === 'due_payment') {
      const id = Number(o.payload?.due_id);
      if (id > 0) dirtyDueIds.add(id);
    }
  }

  await db.transaction('rw', db.dues, async () => {
    for (const r of rows) {
      const id = Number(r?.id);
      if (!(id > 0) || deletedDueIds.has(id) || dirtyDueIds.has(id)) continue;
      await db.dues.put({
        id,
        local_id: r.local_id || `srv-due-${id}`,
        due_type: r.due_type === 'receivable' ? 'receivable' : 'payable',
        party_name: String(r.party_name || ''),
        party_phone: r.party_phone || null,
        reference: r.reference || null,
        total_amount: Number(r.total_amount) || 0,
        amount_paid: Number(r.amount_paid) || 0,
        balance_due: Number(r.balance_due) || 0,
        status: r.status || 'unpaid',
        due_date: r.due_date ? String(r.due_date).slice(0, 10) : null,
        note: r.note || null,
        payment_count: Number(r.payment_count) || 0,
        last_paid_at: r.last_paid_at || null,
        created_at: r.created_at || new Date().toISOString(),
      });
    }
    if (localNeg.length > 0) await db.dues.bulkPut(localNeg);
  });
}

export async function getOfflineDues(params?: { type?: string; status?: string; q?: string }) {
  const today = toLocalYmd(new Date());
  const monthPrefix = today.slice(0, 7);
  const [allDues, allPayments] = await Promise.all([db.dues.toArray(), db.duePayments.toArray()]);

  const active = allDues.filter((d) => d.status !== 'cancelled');
  const isOverdue = (d: LocalDue) =>
    Boolean(d.due_date && d.due_date.slice(0, 10) < today && (d.status === 'unpaid' || d.status === 'partial'));

  const summary = {
    total_payable_open: 0,
    payable_open_count: 0,
    total_receivable_open: 0,
    receivable_open_count: 0,
    overdue_amount: 0,
    overdue_count: 0,
    paid_this_month: allPayments
      .filter((p) => p.paid_at && toLocalYmd(p.paid_at).startsWith(monthPrefix))
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0),
  };

  for (const d of active) {
    const open = d.status === 'unpaid' || d.status === 'partial';
    if (open) {
      if (d.due_type === 'payable') {
        summary.total_payable_open += Number(d.balance_due) || 0;
        summary.payable_open_count += 1;
      } else {
        summary.total_receivable_open += Number(d.balance_due) || 0;
        summary.receivable_open_count += 1;
      }
      if (isOverdue(d)) {
        summary.overdue_amount += Number(d.balance_due) || 0;
        summary.overdue_count += 1;
      }
    }
  }

  const q = (params?.q || '').trim().toLowerCase();
  const filtered = active.filter((d) => {
    if (params?.type && params.type !== 'all' && d.due_type !== params.type) return false;
    if (params?.status === 'open' && !(d.status === 'unpaid' || d.status === 'partial')) return false;
    if (params?.status === 'paid' && d.status !== 'paid') return false;
    if (params?.status === 'overdue' && !isOverdue(d)) return false;
    if (q) {
      const hay = [d.party_name, d.party_phone, d.reference, d.note].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));

  return {
    dues: filtered.map((d) => ({
      ...d,
      total_amount: String(d.total_amount),
      amount_paid: String(d.amount_paid),
      balance_due: String(d.balance_due),
      payment_count: String(d.payment_count || 0),
    })),
    summary,
  };
}

export async function saveOfflineDue(data: {
  due_type: 'payable' | 'receivable';
  party_name: string;
  party_phone?: string | null;
  reference?: string | null;
  total_amount: number;
  amount_paid?: number;
  due_date?: string | null;
  note?: string | null;
  payment_method?: string;
}): Promise<LocalDue> {
  const now = new Date().toISOString();
  const total = Math.max(0, Number(data.total_amount) || 0);
  const paid = Math.min(Math.max(0, Number(data.amount_paid) || 0), total);
  const balance = Math.max(0, Math.round((total - paid) * 100) / 100);
  const status: LocalDue['status'] = balance <= 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid';

  const due: LocalDue = {
    id: nextLocalId(),
    local_id: generateUuid(),
    due_type: data.due_type === 'receivable' ? 'receivable' : 'payable',
    party_name: data.party_name.trim(),
    party_phone: data.party_phone?.trim() || null,
    reference: data.reference?.trim() || null,
    total_amount: total,
    amount_paid: paid,
    balance_due: balance,
    status,
    due_date: data.due_date || null,
    note: data.note?.trim() || null,
    payment_count: paid > 0 ? 1 : 0,
    last_paid_at: paid > 0 ? now : null,
    created_at: now,
  };

  await db.dues.put(due);
  if (paid > 0) {
    await db.duePayments.put({
      id: nextLocalId(),
      local_id: generateUuid(),
      due_id: due.id,
      amount: paid,
      payment_method: data.payment_method || 'cash',
      reference: due.reference,
      note: 'Initial payment',
      paid_at: now,
      recorded_by_name: null,
    });
  }

  await queueOutboxAction('due', 'create', {
    ...due,
    payment_method: data.payment_method || 'cash',
  });
  return due;
}

export async function recordOfflineDuePayment(
  dueId: number,
  data: { amount: number; payment_method: string; reference?: string | null; note?: string | null; recorded_by_name?: string | null }
): Promise<LocalDue> {
  const due = await db.dues.get(dueId);
  if (!due) throw new Error('Due record not found');

  const now = new Date().toISOString();
  const applied = Math.min(Math.max(0, Number(data.amount) || 0), Number(due.balance_due) || 0);
  if (applied <= 0) throw new Error('Invalid payment amount');

  const nextPaid = Math.round((Number(due.amount_paid) + applied) * 100) / 100;
  const nextBalance = Math.max(0, Math.round((Number(due.total_amount) - nextPaid) * 100) / 100);
  const nextStatus: LocalDue['status'] = nextBalance <= 0.005 ? 'paid' : 'partial';

  const updated: LocalDue = {
    ...due,
    amount_paid: nextPaid,
    balance_due: nextBalance <= 0.005 ? 0 : nextBalance,
    status: nextStatus,
    payment_count: (Number(due.payment_count) || 0) + 1,
    last_paid_at: now,
  };

  const payment: LocalDuePayment = {
    id: nextLocalId(),
    local_id: generateUuid(),
    due_id: dueId,
    amount: applied,
    payment_method: data.payment_method || 'cash',
    reference: data.reference?.trim() || null,
    note: data.note?.trim() || null,
    paid_at: now,
    recorded_by_name: data.recorded_by_name || null,
  };

  await db.transaction('rw', db.dues, db.duePayments, async () => {
    await db.dues.put(updated);
    await db.duePayments.put(payment);
  });

  await queueOutboxAction('due_payment', 'create', {
    due_id: dueId,
    due_local_id: due.local_id,
    amount: applied,
    payment_method: payment.payment_method,
    reference: payment.reference,
    note: payment.note,
    local_id: payment.local_id,
  });

  return updated;
}

export async function deleteOfflineDue(dueId: number): Promise<void> {
  await db.dues.update(dueId, { status: 'cancelled' });
  if (dueId < 0) {
    const pending = await db.outboxQueue
      .where('status')
      .anyOf(['pending', 'error'])
      .filter(
        (o) =>
          (o.entity_type === 'due' && Number(o.payload?.id) === dueId) ||
          (o.entity_type === 'due_payment' && Number(o.payload?.due_id) === dueId)
      )
      .toArray();
    if (pending.length > 0) {
      await db.outboxQueue.bulkDelete(pending.map((o) => o.id));
      notifyOutboxChanged();
    }
    return;
  }
  await queueOutboxAction('due', 'delete', { id: dueId });
}

export async function getOfflineDuePayments(dueId: number) {
  const rows = await db.duePayments.where('due_id').equals(dueId).toArray();
  return rows
    .sort((a, b) => (b.paid_at || '').localeCompare(a.paid_at || ''))
    .map((p) => ({
      id: p.id,
      amount: String(p.amount),
      payment_method: p.payment_method,
      reference: p.reference,
      note: p.note,
      paid_at: p.paid_at,
      recorded_by_name: p.recorded_by_name,
    }));
}

// ---------------------------------------------------------------------------
// SUPPLIERS & OFFLINE PURCHASING SUGGESTIONS
// ---------------------------------------------------------------------------

export async function cacheOnlineSuppliers(rows: any[]): Promise<void> {
  if (!Array.isArray(rows)) return;
  const localNeg = await db.suppliers.filter((s) => s.id < 0).toArray();
  const serverNames = new Set(rows.map((s) => String(s?.name || '').trim().toLowerCase()));
  const keepLocal = localNeg.filter((s) => !serverNames.has(s.name.trim().toLowerCase()));

  await db.transaction('rw', db.suppliers, async () => {
    await db.suppliers.clear();
    const mapped: LocalSupplier[] = rows
      .filter((r) => r && Number(r.id) > 0)
      .map((r) => ({
        id: Number(r.id),
        local_id: r.local_id || `srv-sup-${r.id}`,
        name: String(r.name || ''),
        phone: r.phone || null,
        email: r.email || null,
        address: r.address || null,
        notes: r.notes || null,
        lead_time_days: Number(r.lead_time_days ?? 3) || 3,
        product_count: Number(r.product_count) || 0,
        order_count: Number(r.order_count) || 0,
        created_at: r.created_at || new Date().toISOString(),
      }));
    if (mapped.length > 0) await db.suppliers.bulkPut(mapped);
    if (keepLocal.length > 0) await db.suppliers.bulkPut(keepLocal);
  });
}

export async function getOfflineSuppliers() {
  const [sups, prods] = await Promise.all([db.suppliers.toArray(), getOfflineProducts()]);
  return sups
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
    .map((s) => {
      const linked = prods.filter((p) => (p.supplier || '').trim().toLowerCase() === s.name.trim().toLowerCase()).length;
      return {
        id: s.id,
        name: s.name,
        phone: s.phone,
        email: s.email,
        lead_time_days: s.lead_time_days,
        product_count: String(Math.max(s.product_count || 0, linked)),
        order_count: String(s.order_count || 0),
      };
    });
}

export async function saveOfflineSupplier(data: {
  name: string;
  phone?: string | null;
  email?: string | null;
  lead_time_days?: number;
}): Promise<LocalSupplier> {
  const trimmed = data.name.trim();
  if (!trimmed) throw new Error('Supplier name is required');

  const existingAll = await db.suppliers.toArray();
  const match = existingAll.find((s) => s.name.trim().toLowerCase() === trimmed.toLowerCase());
  if (match) return match;

  const sup: LocalSupplier = {
    id: nextLocalId(),
    local_id: generateUuid(),
    name: trimmed,
    phone: data.phone?.trim() || null,
    email: data.email?.trim() || null,
    lead_time_days: Math.max(0, Math.min(Number(data.lead_time_days ?? 3) || 3, 365)),
    product_count: 0,
    order_count: 0,
    created_at: new Date().toISOString(),
  };
  await db.suppliers.put(sup);
  await queueOutboxAction('supplier', 'create', sup);
  return sup;
}

export async function getOfflinePurchasingSuggestions() {
  const [products, sales, suppliers] = await Promise.all([
    getOfflineProducts(),
    db.salesQueue.toArray(),
    db.suppliers.toArray(),
  ]);

  const cutoff14 = Date.now() - 14 * 86400000;
  const sold14 = new Map<number, number>();
  const lastSaleMs = new Map<number, number>();

  for (const s of sales) {
    const ts = new Date(s.created_at).getTime();
    for (const it of s.items || []) {
      if (!it.product_id) continue;
      if (ts >= cutoff14) sold14.set(it.product_id, (sold14.get(it.product_id) || 0) + (Number(it.quantity) || 0));
      const prev = lastSaleMs.get(it.product_id) || 0;
      if (ts > prev) lastSaleMs.set(it.product_id, ts);
    }
  }

  const supByName = new Map(suppliers.map((s) => [s.name.trim().toLowerCase(), s]));
  const groupMap = new Map<string, { supplier_id: number | null; supplier_name: string | null; lines: any[]; estimated_total: number }>();
  const deadStock: any[] = [];
  let totalLines = 0;
  let estimatedTotal = 0;
  let deadStockValue = 0;

  for (const p of products) {
    const stock = Number(p.stock_quantity) || 0;
    const threshold = Number(p.low_stock_threshold ?? 5);
    const velocity = (sold14.get(p.id) || 0) / 14;
    const daysLeft = velocity > 0 ? Math.floor(stock / velocity) : null;
    const unitCost = Number(p.cost) || 0;
    const supName = p.supplier?.trim() || null;
    const supRow = supName ? supByName.get(supName.toLowerCase()) : undefined;

    if (stock <= 0 || stock <= threshold || (daysLeft !== null && daysLeft <= 7)) {
      const target = Math.max(threshold * 2, Math.ceil(velocity * 14), 10);
      const suggestedQty = Math.max(1, Math.ceil(target - stock));
      const estCost = Math.round(suggestedQty * unitCost);
      const status = stock <= 0 ? 'out_of_stock' : daysLeft !== null && daysLeft <= 3 ? 'critical' : 'reorder';
      const line = {
        product_id: p.id,
        name: p.name,
        unit: p.unit || 'pcs',
        stock,
        velocity: Math.round(velocity * 100) / 100,
        days_to_stockout: daysLeft,
        suggested_quantity: suggestedQty,
        unit_cost: unitCost,
        estimated_cost: estCost,
        status,
        supplier_id: supRow?.id ?? null,
        supplier_name: supName,
        idle_value: 0,
        days_since_last_sale: null,
      };
      const key = supName ? supName.toLowerCase() : '__none__';
      const grp = groupMap.get(key) || {
        supplier_id: supRow?.id ?? null,
        supplier_name: supName,
        lines: [],
        estimated_total: 0,
      };
      grp.lines.push(line);
      grp.estimated_total += estCost;
      groupMap.set(key, grp);
      totalLines++;
      estimatedTotal += estCost;
    } else if (stock > 0 && velocity === 0) {
      const lastMs = lastSaleMs.get(p.id);
      const daysSince = lastMs ? Math.floor((Date.now() - lastMs) / 86400000) : null;
      if (daysSince === null || daysSince >= 30) {
        const idleVal = Math.round(stock * unitCost);
        deadStockValue += idleVal;
        deadStock.push({
          product_id: p.id,
          name: p.name,
          unit: p.unit || 'pcs',
          stock,
          velocity: 0,
          days_to_stockout: null,
          suggested_quantity: 0,
          unit_cost: unitCost,
          estimated_cost: 0,
          status: 'dead',
          supplier_id: supRow?.id ?? null,
          supplier_name: supName,
          idle_value: idleVal,
          days_since_last_sale: daysSince,
        });
      }
    }
  }

  return {
    groups: Array.from(groupMap.values()),
    total_lines: totalLines,
    estimated_total: estimatedTotal,
    dead_stock: deadStock.sort((a, b) => b.idle_value - a.idle_value).slice(0, 30),
    dead_stock_value: deadStockValue,
  };
}

// ---------------------------------------------------------------------------
// DEFAULT CATALOG SEEDING (FOR OFFLINE FRESH STORES)
// ---------------------------------------------------------------------------

export async function seedDefaultCatalogIfEmpty(): Promise<void> {
  const count = await db.products.count();
  if (count > 0) return;

  const defaultCategories: Category[] = [
    { id: -1, name: 'Alimentation & Épicerie' },
    { id: -2, name: 'Boissons & Jus' },
    { id: -3, name: 'Produits Frais & Laitiers' },
    { id: -4, name: 'Hygiène & Entretien' },
    { id: -5, name: 'Divers' },
  ];

  await db.categories.bulkPut(defaultCategories);

  const defaultProducts: Product[] = [
    {
      id: -1,
      local_id: generateUuid(),
      name: 'Riz Parfumé 5kg',
      sku: 'RIZ-5KG',
      barcode: '618110000001',
      category_id: -1,
      category_name: 'Alimentation & Épicerie',
      price: 4500,
      min_price: 4200,
      cost: 3800,
      stock_quantity: 25,
      unit: 'sac',
      low_stock_threshold: 5,
      supplier: 'Grossiste Central',
      image_url: null,
      active: true,
      updated_at: new Date().toISOString(),
    },
    {
      id: -2,
      local_id: generateUuid(),
      name: 'Huile Végétale 1L',
      sku: 'HUILE-1L',
      barcode: '618110000002',
      category_id: -1,
      category_name: 'Alimentation & Épicerie',
      price: 1350,
      min_price: 1300,
      cost: 1100,
      stock_quantity: 40,
      unit: 'bouteille',
      low_stock_threshold: 10,
      supplier: 'Grossiste Central',
      image_url: null,
      active: true,
      updated_at: new Date().toISOString(),
    },
    {
      id: -3,
      local_id: generateUuid(),
      name: 'Eau Minérale 1.5L',
      sku: 'EAU-1.5L',
      barcode: '618110000003',
      category_id: -2,
      category_name: 'Boissons & Jus',
      price: 400,
      min_price: 350,
      cost: 250,
      stock_quantity: 60,
      unit: 'bouteille',
      low_stock_threshold: 12,
      supplier: 'Brasseries',
      image_url: null,
      active: true,
      updated_at: new Date().toISOString(),
    },
    {
      id: -4,
      local_id: generateUuid(),
      name: 'Savon de Toilette 150g',
      sku: 'SAVON-150G',
      barcode: '618110000004',
      category_id: -4,
      category_name: 'Hygiène & Entretien',
      price: 500,
      min_price: 450,
      cost: 350,
      stock_quantity: 35,
      unit: 'pcs',
      low_stock_threshold: 8,
      supplier: 'Cosmétiques Plus',
      image_url: null,
      active: true,
      updated_at: new Date().toISOString(),
    },
  ];

  await db.products.bulkPut(defaultProducts);
}
