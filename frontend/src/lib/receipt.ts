import { formatMoney, formatFullDateTime, formatDate, paymentLabel } from './format';
import type { StoreProfile } from './auth';
import type { Translate } from './i18n';
import { printElement } from './print';

export interface ReceiptLine {
  product_id?: number | null;
  product_name: string;
  category_name?: string | null;
  quantity: number;
  unit_price: number;
  subtotal: number;
}

/** Everything printed on a receipt, whether it came from the till or the server. */
export interface ReceiptData {
  receipt_number: string;
  created_at: string;
  seller_name: string;
  customer_name?: string;
  customer_phone?: string;
  /** Database ID when persisted on the server (proforma or sale). */
  proforma_id?: number;
  sale_id?: number;
  edited?: boolean;
  /**
   * A quote, not a sale. Nothing has been paid, no stock has moved and no record
   * exists on the server — so the payment block is replaced by a validity date
   * and a disclaimer that has to survive printing.
   */
  is_proforma?: boolean;
  /** ISO date this quote stops being honoured. Pro forma only. */
  valid_until?: string;
  items: ReceiptLine[];
  subtotal: number;
  discount: number;
  total: number;
  payment_method: string;
  /** Omitted on a pro forma — no money has changed hands. */
  amount_paid?: number;
  change?: number;
  /** Shown so the seller knows whether the sale has reached the server yet. */
  synced?: boolean;
}

/** How long a quote is honoured for. Prices and stock move; a quote cannot bind the shop forever. */
export const PROFORMA_VALID_DAYS = 7;

export function proformaValidUntil(from: string | Date = new Date()): string {
  const date = new Date(from);
  date.setDate(date.getDate() + PROFORMA_VALID_DAYS);
  return date.toISOString();
}

/**
 * Print a receipt sheet on its own (see printElement). Without an element it
 * falls back to the most recently rendered `.print-area` sheet.
 */
export function printReceipt(sheet?: Element | null) {
  const areas = document.querySelectorAll('.print-area');
  printElement(sheet ?? areas[areas.length - 1] ?? null);
}

/**
 * Plain-text receipt for WhatsApp/SMS sharing, in the till's language — the
 * same words as the printed sheet, so the customer gets one receipt, not two.
 */
export function receiptToText(receipt: ReceiptData, store: StoreProfile, t: Translate): string {
  const lines: string[] = [];
  if (receipt.is_proforma) {
    lines.push(`*** ${t('receipt.proformaHeader')} ***`);
  }
  lines.push(store.name.toUpperCase());
  if (store.address) lines.push(store.address);
  if (store.phone) lines.push(`${t('receipt.storePhone')} ${store.phone}`);
  lines.push('');
  lines.push(`${receipt.is_proforma ? t('receipt.proformaTitle') : t('receipt.number')}: ${receipt.receipt_number}`);
  lines.push(formatFullDateTime(receipt.created_at));
  lines.push(`${t('receipt.servedBy')}: ${receipt.seller_name}`);
  if (receipt.customer_name) lines.push(`${t('receipt.customer')}: ${receipt.customer_name}`);
  if (receipt.customer_phone) lines.push(`${t('receipt.phone')}: ${receipt.customer_phone}`);
  lines.push('--------------------------------');

  for (const item of receipt.items) {
    lines.push(`${item.quantity} x ${item.product_name}`);
    lines.push(`   ${formatMoney(item.subtotal)}`);
  }

  lines.push('--------------------------------');
  if (receipt.discount > 0) {
    lines.push(`${t('pos.subtotal')}: ${formatMoney(receipt.subtotal)}`);
    lines.push(`${t('pos.discount')}: -${formatMoney(receipt.discount)}`);
  }
  lines.push(`${receipt.is_proforma ? t('receipt.proformaTotal') : t('receipt.total')}: ${formatMoney(receipt.total)}`);

  // A quote must never read as a paid receipt once it is out of the shop and in
  // someone's messages — no payment line, and the disclaimer travels with it.
  if (receipt.is_proforma) {
    if (receipt.valid_until) lines.push(`${t('receipt.validUntil')}: ${formatDate(receipt.valid_until)}`);
    lines.push('');
    lines.push(t('receipt.proformaNotice'));
  } else {
    lines.push(
      `${t('receipt.paidBy', { method: paymentLabel(receipt.payment_method, t) })}: ${formatMoney(receipt.amount_paid ?? 0)}`
    );
    if ((receipt.change ?? 0) > 0) lines.push(`${t('receipt.change')}: ${formatMoney(receipt.change ?? 0)}`);
  }

  lines.push('');
  lines.push(store.receipt_footer || t('receipt.thankYou'));
  return lines.join('\n');
}

export const canShareReceipt = typeof navigator !== 'undefined' && Boolean(navigator.share);

/**
 * Share via the OS share sheet, falling back to the clipboard on desktop.
 * @returns a short status message to show the user, or null if they cancelled.
 */
export async function shareReceipt(receipt: ReceiptData, store: StoreProfile, t: Translate): Promise<string | null> {
  const text = receiptToText(receipt, store, t);
  const label = receipt.is_proforma ? t('receipt.proformaTitle') : t('receipt.number');
  try {
    if (navigator.share) {
      await navigator.share({ title: `${label} ${receipt.receipt_number}`, text });
      return null;
    }
    await navigator.clipboard.writeText(text);
    return t(receipt.is_proforma ? 'receipt.proformaCopied' : 'receipt.copied');
  } catch (err: any) {
    if (err?.name === 'AbortError') return null;
    return t('receipt.shareFailed');
  }
}
