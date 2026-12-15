import {
  db,
  type Product,
  type Category,
  type Customer,
  type Expense,
  type OutboxItem,
  generateUuid,
  getMeta,
  setMeta,
  META,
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
  return item;
}

export async function getPendingOutboxItems(): Promise<OutboxItem[]> {
  return db.outboxQueue.where('status').equals('pending').sortBy('created_at');
}

// ---------------------------------------------------------------------------
// PRODUCTS & CATEGORIES
// ---------------------------------------------------------------------------

export async function getOfflineProducts(options?: { includeInactive?: boolean }): Promise<Product[]> {
  const all = await db.products.toArray();
  if (options?.includeInactive) return all;
  return all.filter((p) => p.active !== false);
}

export async function getOfflineCategories(): Promise<Category[]> {
  return db.categories.toArray();
}

export async function saveOfflineProduct(
  data: Partial<Product> & { name: string; price: number }
): Promise<Product> {
  const now = new Date().toISOString();
  let product: Product;

  if (data.id && (await db.products.get(data.id))) {
    // Update existing product
    const existing = (await db.products.get(data.id))!;
    product = {
      ...existing,
      ...data,
      price: Number(data.price),
      cost: Number(data.cost ?? existing.cost ?? 0),
      min_price: Number(data.min_price ?? data.price ?? existing.min_price),
      stock_quantity: Number(data.stock_quantity ?? existing.stock_quantity ?? 0),
      low_stock_threshold: Number(data.low_stock_threshold ?? existing.low_stock_threshold ?? 5),
      updated_at: now,
    };
    await db.products.put(product);
    await queueOutboxAction('product', 'update', product);
  } else {
    // Create new product
    const id = data.id || nextLocalId();
    const localId = data.local_id || generateUuid();
    product = {
      id,
      local_id: localId,
      name: data.name.trim(),
      sku: data.sku?.trim() || null,
      barcode: data.barcode?.trim() || null,
      category_id: data.category_id ?? null,
      category_name: data.category_name ?? null,
      price: Number(data.price),
      min_price: Number(data.min_price ?? data.price),
      cost: Number(data.cost ?? 0),
      stock_quantity: Number(data.stock_quantity ?? 0),
      unit: data.unit || 'pcs',
      low_stock_threshold: Number(data.low_stock_threshold ?? 5),
      supplier: data.supplier?.trim() || null,
      image_url: data.image_url || null,
      active: data.active !== false,
      updated_at: now,
    };
    await db.products.put(product);
    await queueOutboxAction('product', 'create', product);
  }

  return product;
}

export async function deleteOfflineProduct(id: number): Promise<void> {
  const existing = await db.products.get(id);
  if (!existing) return;

  // Soft delete locally
  await db.products.update(id, { active: false, updated_at: new Date().toISOString() });
  await queueOutboxAction('product', 'delete', { id, local_id: existing.local_id });
}

export async function adjustOfflineStock(
  productId: number,
  delta: number,
  reason: string
): Promise<number> {
  const product = await db.products.get(productId);
  if (!product) throw new Error('Product not found');

  const newStock = Math.max(0, Number(product.stock_quantity) + delta);
  await db.products.update(productId, {
    stock_quantity: newStock,
    updated_at: new Date().toISOString(),
  });

  await queueOutboxAction('inventory', 'update', {
    product_id: productId,
    local_id: product.local_id,
    delta,
    new_stock: newStock,
    reason,
    created_at: new Date().toISOString(),
  });

  return newStock;
}

// ---------------------------------------------------------------------------
// CUSTOMERS
// ---------------------------------------------------------------------------

export async function getOfflineCustomers(): Promise<Customer[]> {
  return db.customers.toArray();
}

export async function saveOfflineCustomer(data: Partial<Customer> & { name: string }): Promise<Customer> {
  const now = new Date().toISOString();
  let customer: Customer;

  if (data.id && (await db.customers.get(data.id))) {
    const existing = (await db.customers.get(data.id))!;
    customer = {
      ...existing,
      ...data,
      name: data.name.trim(),
      phone: data.phone?.trim() || existing.phone || null,
      email: data.email?.trim() || existing.email || null,
    };
    await db.customers.put(customer);
    await queueOutboxAction('customer', 'update', customer);
  } else {
    const id = data.id || nextLocalId();
    customer = {
      id,
      local_id: data.local_id || generateUuid(),
      name: data.name.trim(),
      phone: data.phone?.trim() || null,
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

// ---------------------------------------------------------------------------
// EXPENSES
// ---------------------------------------------------------------------------

export async function getOfflineExpenses(): Promise<Expense[]> {
  return db.expenses.orderBy('created_at').reverse().toArray();
}

export async function recordOfflineExpense(data: {
  category: string;
  amount: number;
  description?: string;
  seller_id?: number;
}): Promise<Expense> {
  const expense: Expense = {
    id: nextLocalId(),
    local_id: generateUuid(),
    category: data.category.trim(),
    amount: Number(data.amount),
    description: data.description?.trim() || null,
    seller_id: data.seller_id ?? 0,
    created_at: new Date().toISOString(),
  };

  await db.expenses.add(expense);
  await queueOutboxAction('expense', 'create', expense);
  return expense;
}

// ---------------------------------------------------------------------------
// OFFLINE DASHBOARD & METRICS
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
