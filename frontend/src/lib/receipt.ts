import { formatMoney, formatFullDateTime, formatDate, paymentLabel } from './format';
import type { StoreProfile } from './auth';

export interface ReceiptLine {
  product_name: string;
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
 * Print the receipt currently on screen.
 *
 * The printable sheet is already in the DOM behind a `print-area` class; the
 * print stylesheet hides everything else. Going through the browser's own print
 * dialog is what makes "Save as PDF" and paired thermal printers both work,
 * including on phones where popup windows are blocked.
 */
export function printReceipt() {
  window.print();
}

/** Plain-text receipt for WhatsApp/SMS sharing. */
export function receiptToText(receipt: ReceiptData, store: StoreProfile): string {
  const lines: string[] = [];
  if (receipt.is_proforma) {
    lines.push('*** PRO FORMA RECEIPT ***');
  }
  lines.push(store.name.toUpperCase());
  if (store.address) lines.push(store.address);
  if (store.phone) lines.push(`Tel: ${store.phone}`);
  lines.push('');
  lines.push(`${receipt.is_proforma ? 'Pro Forma' : 'Receipt'}: ${receipt.receipt_number}`);
  lines.push(formatFullDateTime(receipt.created_at));
  lines.push(`Served by: ${receipt.seller_name}`);
  if (receipt.customer_name) lines.push(`Customer: ${receipt.customer_name}`);
  if (receipt.customer_phone) lines.push(`Phone: ${receipt.customer_phone}`);
  lines.push('--------------------------------');

  for (const item of receipt.items) {
    lines.push(`${item.quantity} x ${item.product_name}`);
    lines.push(`   ${formatMoney(item.subtotal)}`);
  }

  lines.push('--------------------------------');
  if (receipt.discount > 0) {
    lines.push(`Subtotal: ${formatMoney(receipt.subtotal)}`);
    lines.push(`Discount: -${formatMoney(receipt.discount)}`);
  }
  lines.push(`TOTAL: ${formatMoney(receipt.total)}`);

  // A quote must never read as a paid receipt once it is out of the shop and in
  // someone's messages — no payment line, and the disclaimer travels with it.
  if (receipt.is_proforma) {
    if (receipt.valid_until) lines.push(`Valid until: ${formatDate(receipt.valid_until)}`);
    lines.push('');
    lines.push('Quote only — not a proof of payment.');
  } else {
    lines.push(`Paid by ${paymentLabel(receipt.payment_method)}: ${formatMoney(receipt.amount_paid ?? 0)}`);
    if ((receipt.change ?? 0) > 0) lines.push(`Change: ${formatMoney(receipt.change ?? 0)}`);
  }

  if (store.receipt_footer) {
    lines.push('');
    lines.push(store.receipt_footer);
  }
  return lines.join('\n');
}

export const canShareReceipt = typeof navigator !== 'undefined' && Boolean(navigator.share);

/**
 * Share via the OS share sheet, falling back to the clipboard on desktop.
 * @returns a short status message to show the user, or null if they cancelled.
 */
export async function shareReceipt(receipt: ReceiptData, store: StoreProfile): Promise<string | null> {
  const text = receiptToText(receipt, store);
  const label = receipt.is_proforma ? 'Pro Forma' : 'Receipt';
  try {
    if (navigator.share) {
      await navigator.share({ title: `${label} ${receipt.receipt_number}`, text });
      return null;
    }
    await navigator.clipboard.writeText(text);
    return `${label} copied to clipboard`;
  } catch (err: any) {
    if (err?.name === 'AbortError') return null;
    return 'Could not share the receipt';
  }
}
