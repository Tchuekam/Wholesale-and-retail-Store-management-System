/**
 * MAGIDA AGENT WORKING MEMORY, ENTITY REFERENCE RESOLVER & HISTORY COMPACTOR
 *
 * Keeps multi-turn conversations sharp and ultra-low-token without dumping raw
 * verbose chat logs into every LLM call:
 *   1. Tenant- & user-isolated working entity memory keyed by (storeId, userId, threadId)
 *      with strict TTL & bounded LRU eviction — Store A can NEVER read Store B's context.
 *   2. Automatically harvests referenced entities (products, suppliers, customers,
 *      purchase orders, dues, active objective, recent actions) from every tool result
 *      so follow-up commands like "restock that product", "remind those customers",
 *      or "use the last supplier" resolve cleanly to exact grounded IDs and names.
 *   3. Compacts long conversation histories: keeps the last 3 turns crisp and rolls
 *      older turns into a tiny structured summary (~40-80 tokens instead of 1,000+).
 *   4. Produces a concise, clean `spoken_reply` suitable for TTS voice execution
 *      (strips markdown, bullets, URLs, and verbose tables into 1-2 crisp sentences).
 */

'use strict';

const MAX_CONTEXT_ENTRIES = 500;
const CONTEXT_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

// Map<"storeId:userId:threadId", WorkingContext>
const workingContexts = new Map();

function contextKey(storeId, userId, threadId) {
  const sid = Number(storeId) || 0;
  const uid = Number(userId) || 0;
  const tid = String(threadId || 'default').slice(0, 64);
  return `${sid}:${uid}:${tid}`;
}

function pruneContexts() {
  const now = Date.now();
  for (const [k, v] of workingContexts.entries()) {
    if (now - v.updatedAt > CONTEXT_TTL_MS) {
      workingContexts.delete(k);
    }
  }
  if (workingContexts.size > MAX_CONTEXT_ENTRIES) {
    const entries = [...workingContexts.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
    const excess = workingContexts.size - MAX_CONTEXT_ENTRIES;
    for (let i = 0; i < excess; i++) {
      workingContexts.delete(entries[i][0]);
    }
  }
}

function getWorkingContext(storeId, userId, threadId = 'default') {
  pruneContexts();
  const key = contextKey(storeId, userId, threadId);
  const existing = workingContexts.get(key);
  if (existing && Number(existing.storeId) === Number(storeId)) {
    existing.updatedAt = Date.now();
    return existing;
  }
  const fresh = {
    storeId: Number(storeId),
    userId: Number(userId),
    threadId: String(threadId || 'default').slice(0, 64),
    products: [],    // [{ id, name, price, stock }]
    suppliers: [],   // [{ id, name }]
    customers: [],   // [{ id, name, phone }]
    pos: [],         // [{ id, po_number, supplier_name }]
    dues: [],        // [{ id, party_name, balance_due }]
    activeGoal: null,
    recentTools: [],
    updatedAt: Date.now(),
  };
  workingContexts.set(key, fresh);
  return fresh;
}

function mergeEntities(list, incoming, maxItems = 6) {
  if (!Array.isArray(incoming) || incoming.length === 0) return list;
  const out = [];
  const seen = new Set();
  for (const item of [...incoming, ...list]) {
    if (!item) continue;
    const key = item.id !== undefined && item.id !== null
      ? `id:${item.id}`
      : `name:${String(item.name || item.party_name || item.po_number || '').toLowerCase()}`;
    if (!key || key === 'name:' || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Extract concrete entities from a tool result and merge them into the
 * tenant-isolated working context for follow-up reference resolution.
 */
function recordEntitiesFromToolResult(workingCtx, toolName, result) {
  if (!workingCtx || !result || typeof result !== 'object' || result.error) return;
  workingCtx.updatedAt = Date.now();
  workingCtx.recentTools = [toolName, ...workingCtx.recentTools.filter((t) => t !== toolName)].slice(0, 6);

  const products = [];
  const suppliers = [];
  const customers = [];
  const pos = [];
  const dues = [];

  // Single product result
  if (result.product && typeof result.product === 'object') {
    products.push({
      id: result.product.id,
      name: result.product.name,
      price: result.product.price,
      stock: result.product.stock_quantity,
    });
  }
  // Product lists
  const productArrays = [
    result.products,
    result.items,
    result.money_losers,
    result.recommendations,
    result.candidates,
    result.low_stock,
  ];
  for (const arr of productArrays) {
    if (!Array.isArray(arr)) continue;
    for (const it of arr.slice(0, 6)) {
      if (it && (it.product_id || it.id) && (it.product_name || it.name)) {
        products.push({
          id: it.product_id || it.id,
          name: it.product_name || it.name,
          price: it.price ?? it.suggested_price,
          stock: it.stock_quantity ?? it.stock,
        });
      }
      if (it && (it.supplier_id || it.supplier_name)) {
        suppliers.push({ id: it.supplier_id || null, name: it.supplier_name });
      }
    }
  }

  // Suppliers
  if (result.supplier && typeof result.supplier === 'object') {
    suppliers.push({ id: result.supplier.id, name: result.supplier.name });
  }
  if (Array.isArray(result.suppliers)) {
    for (const s of result.suppliers.slice(0, 6)) {
      if (s?.name) suppliers.push({ id: s.id, name: s.name });
    }
  }
  if (Array.isArray(result.by_supplier)) {
    for (const s of result.by_supplier.slice(0, 6)) {
      if (s?.supplier_name) suppliers.push({ id: s.supplier_id || null, name: s.supplier_name });
    }
  }

  // Customers
  if (result.customer && typeof result.customer === 'object') {
    customers.push({ id: result.customer.id, name: result.customer.name, phone: result.customer.phone });
  }
  if (Array.isArray(result.customers)) {
    for (const c of result.customers.slice(0, 6)) {
      if (c?.name) customers.push({ id: c.id, name: c.name, phone: c.phone });
    }
  }

  // Purchase orders
  if (result.purchase_order && typeof result.purchase_order === 'object') {
    pos.push({
      id: result.purchase_order.id,
      po_number: result.purchase_order.reference || result.purchase_order.po_number,
      supplier_name: result.purchase_order.supplier_name,
    });
  }
  if (Array.isArray(result.purchase_orders)) {
    for (const p of result.purchase_orders.slice(0, 5)) {
      if (p?.id) pos.push({ id: p.id, po_number: p.reference || p.po_number, supplier_name: p.supplier_name });
    }
  }

  // Dues / receivables
  if (result.due && typeof result.due === 'object') {
    dues.push({ id: result.due.id, party_name: result.due.party_name, balance_due: result.due.balance_due });
  }
  const dueArrays = [result.dues, result.prioritized_dues];
  for (const arr of dueArrays) {
    if (!Array.isArray(arr)) continue;
    for (const d of arr.slice(0, 6)) {
      if (d?.id && d?.party_name) {
        dues.push({ id: d.id, party_name: d.party_name, balance_due: d.balance_due });
        if (d.party_phone || d.due_type === 'receivable') {
          customers.push({ id: null, name: d.party_name, phone: d.party_phone || null });
        }
      }
    }
  }

  if (products.length) workingCtx.products = mergeEntities(workingCtx.products, products, 6);
  if (suppliers.length) workingCtx.suppliers = mergeEntities(workingCtx.suppliers, suppliers, 5);
  if (customers.length) workingCtx.customers = mergeEntities(workingCtx.customers, customers, 6);
  if (pos.length) workingCtx.pos = mergeEntities(workingCtx.pos, pos, 4);
  if (dues.length) workingCtx.dues = mergeEntities(workingCtx.dues, dues, 5);
}

/**
 * Render working entity memory as an ultra-compact reference hint block (~40-80 tokens).
 * Only included when non-empty so zero tokens are wasted on fresh conversations.
 */
function formatWorkingContextBlock(workingCtx) {
  if (!workingCtx) return '';
  const parts = [];
  if (workingCtx.activeGoal) parts.push(`Goal: ${String(workingCtx.activeGoal).slice(0, 120)}`);
  if (workingCtx.products.length) {
    parts.push(
      `Recent products: ${workingCtx.products
        .slice(0, 4)
        .map((p) => `#${p.id ?? '?'} ${p.name}${p.stock !== undefined ? ` (stk:${p.stock})` : ''}`)
        .join(', ')}`
    );
  }
  if (workingCtx.suppliers.length) {
    parts.push(`Recent suppliers: ${workingCtx.suppliers.slice(0, 3).map((s) => `${s.id ? `#${s.id} ` : ''}${s.name}`).join(', ')}`);
  }
  if (workingCtx.customers.length) {
    parts.push(`Recent customers: ${workingCtx.customers.slice(0, 4).map((c) => `${c.id ? `#${c.id} ` : ''}${c.name}`).join(', ')}`);
  }
  if (workingCtx.pos.length) {
    parts.push(`Recent POs: ${workingCtx.pos.slice(0, 3).map((p) => `#${p.id} ${p.po_number || ''}`).join(', ')}`);
  }
  if (workingCtx.dues.length) {
    parts.push(`Recent dues: ${workingCtx.dues.slice(0, 3).map((d) => `#${d.id} ${d.party_name} (${d.balance_due})`).join(', ')}`);
  }
  if (parts.length === 0) return '';
  return `SESSION ENTITY CONTEXT (use to resolve "that product", "last supplier", "those customers", etc.):\n${parts.join('\n')}`;
}

/**
 * Compact conversation history to keep input tokens low while preserving continuity:
 *   - Older turns beyond the last 3 messages are compressed into a 1-2 line topic summary.
 *   - The last 3 messages are trimmed cleanly to 280 chars each.
 */
function compactConversationHistory(history = []) {
  if (!Array.isArray(history) || history.length === 0) return '';
  const clean = history
    .filter((m) => m && typeof m.content === 'string' && m.content.trim())
    .slice(-12);
  if (clean.length === 0) return '';

  const recentCount = 4;
  const older = clean.slice(0, Math.max(0, clean.length - recentCount));
  const recent = clean.slice(-recentCount);

  const lines = [];
  if (older.length > 0) {
    const olderTopics = older
      .filter((m) => m.role === 'user')
      .map((m) => m.content.replace(/\s+/g, ' ').trim().slice(0, 75))
      .slice(-3);
    if (olderTopics.length > 0) {
      lines.push(`EARLIER TOPICS: ${olderTopics.join(' -> ')}`);
    }
  }
  for (const m of recent) {
    const tag = m.role === 'assistant' ? 'A' : 'U';
    const text = m.content.replace(/\s+/g, ' ').trim().slice(0, 280);
    lines.push(`${tag}: ${text}`);
  }
  return lines.join('\n');
}

/**
 * Build a crisp, natural 1-2 sentence spoken response for Voice-to-Execution mode
 * (strips markdown, bullet formatting, raw links, and code blocks so TTS reads cleanly).
 */
function buildSpokenReply(reply, language = 'en') {
  const text = String(reply || '')
    .replace(/```[\s\S]*?```/g, ' ')
    // Characters escaped so they show as text (\*, \[ …) are read as themselves.
    .replace(/\\([\\`*_[\]~|<>#-])/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    // Table separator rows and horizontal rules say nothing.
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, '')
    // A line that ends in a colon introduces a list: end the sentence there,
    // and read each list item as a sentence of its own.
    .replace(/:[ \t]*\n/g, '.\n')
    .replace(/^[ \t]*(?:\d+\.|[-+*])[ \t]+(.*)$/gm, (_, item) => {
      const t = item.trim();
      return ` ${/[.!?…]$/.test(t) ? t : `${t}.`}`;
    })
    .replace(/[*`~\\]/g, '')
    .replace(/[_#>|]/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return language === 'fr' ? 'Terminé.' : 'Done.';

  // Extract first 2 crisp sentences capped at ~220 chars for fast spoken delivery
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  let out = '';
  for (const s of sentences) {
    if ((out + ' ' + s).trim().length > 220 && out.length > 0) break;
    out = (out ? `${out} ${s}` : s).trim();
    if (out.split(/[.!?]/).filter(Boolean).length >= 2) break;
  }
  if (!out) out = text.slice(0, 220);
  if (out.length > 230) out = `${out.slice(0, 225).trim()}…`;
  return out;
}

function clearWorkingContext(storeId, userId, threadId = 'default') {
  workingContexts.delete(contextKey(storeId, userId, threadId));
}

module.exports = {
  getWorkingContext,
  recordEntitiesFromToolResult,
  formatWorkingContextBlock,
  compactConversationHistory,
  buildSpokenReply,
  clearWorkingContext,
};
