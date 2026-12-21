import React, { useRef, useState } from 'react';
import { Printer, Share2, X, CheckCircle2, Clock, Pencil } from 'lucide-react';
import { formatMoney, formatFullDateTime, formatDate, paymentLabel } from '../lib/format';
import { printReceipt, shareReceipt, type ReceiptData } from '../lib/receipt';
import { useAuth } from '../lib/auth';
import { useT } from '../lib/i18n';

/**
 * The printable receipt itself. Rendered on screen as a ticket and, when the
 * user prints, copied onto an otherwise empty page (lib/print.ts, index.css).
 */
export function ReceiptSheet({ receipt }: { receipt: ReceiptData }) {
  const { store } = useAuth();
  const t = useT();

  return (
    <div className="print-area font-mono text-[13px] leading-relaxed text-ink">
      <div className="text-center">
        {store?.logo_url && (
          <img
            src={store.logo_url}
            alt={store?.name ?? ''}
            className="w-16 h-16 object-contain mx-auto mb-2 print:w-14 print:h-14"
          />
        )}
        {receipt.is_proforma && (
          // Printers drop background colour, so the stamp is carried by a border
          // and dark text — it has to be unmistakable on the paper handed over.
          <div
            className="inline-block mb-1.5 px-3 py-0.5 rounded-full border border-royal-300 bg-royal-100 text-royal-700
                       font-display font-extrabold text-[11px] uppercase tracking-wider
                       print:border-black print:text-black print:rounded-none"
          >
            {t('receipt.proformaHeader')}
          </div>
        )}
        <div className="font-display font-extrabold text-base tracking-wide uppercase">{store?.name}</div>
        {store?.address && <div className="text-[11px] text-ink/60">{store.address}</div>}
        {store?.phone && <div className="text-[11px] text-ink/60">{t('receipt.storePhone')} {store.phone}</div>}
        {store?.email && <div className="text-[11px] text-ink/60">{store.email}</div>}
      </div>

      <div className="ticket-edge mt-3 pt-3 space-y-0.5 text-[11px] text-ink/70">
        <div className="flex justify-between gap-3">
          <span>{receipt.is_proforma ? t('receipt.proformaTitle') : t('receipt.number')}</span>
          <span className="font-semibold text-ink">{receipt.receipt_number}</span>
        </div>
        <div className="flex justify-between gap-3">
          <span>{t('receipt.date')}</span>
          <span>{formatFullDateTime(receipt.created_at)}</span>
        </div>
        <div className="flex justify-between gap-3">
          <span>{t('receipt.servedBy')}</span>
          <span>{receipt.seller_name}</span>
        </div>
        {receipt.customer_name && (
          <div className="flex justify-between gap-3 pt-1 border-t border-dashed border-black/10">
            <span>{t('receipt.customer')}</span>
            <span className="font-semibold text-ink">{receipt.customer_name}</span>
          </div>
        )}
        {receipt.customer_phone && (
          <div className="flex justify-between gap-3">
            <span>{t('receipt.phone')}</span>
            <span className="font-semibold text-ink">{receipt.customer_phone}</span>
          </div>
        )}
        {receipt.is_proforma && receipt.valid_until && (
          <div className="flex justify-between gap-3">
            <span>{t('receipt.validUntil')}</span>
            <span className="font-semibold text-ink">{formatDate(receipt.valid_until)}</span>
          </div>
        )}
      </div>

      <div className="ticket-edge mt-3 pt-3 space-y-1.5">
        {receipt.items.map((line, i) => (
          <div key={i} className="flex justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate">{line.product_name}</div>
              <div className="text-[11px] text-ink/50">
                {line.quantity} × {formatMoney(line.unit_price)}
              </div>
            </div>
            <div className="font-semibold whitespace-nowrap">{formatMoney(line.subtotal)}</div>
          </div>
        ))}
      </div>

      <div className="ticket-edge mt-3 pt-3 space-y-1">
        {receipt.discount > 0 && (
          <>
            <Row label={t('pos.subtotal')} value={formatMoney(receipt.subtotal)} />
            <Row label={t('pos.discount')} value={`− ${formatMoney(receipt.discount)}`} />
          </>
        )}
        <div className="flex justify-between items-baseline font-display font-extrabold text-lg pt-1">
          <span>{receipt.is_proforma ? t('receipt.proformaTotal') : t('receipt.total')}</span>
          <span>{formatMoney(receipt.total)}</span>
        </div>
        {/* A quote has taken no money, so it shows no payment or change. */}
        {!receipt.is_proforma && (
          <>
            <Row label={paymentLabel(receipt.payment_method, t)} value={formatMoney(receipt.amount_paid ?? 0)} />
            {(receipt.change ?? 0) > 0 && <Row label={t('receipt.change')} value={formatMoney(receipt.change ?? 0)} />}
          </>
        )}
      </div>

      {/* The disclaimer is part of the document, not part of the screen: it has to
          be on the paper the customer walks out with, or a quote is indistinguishable
          from a paid receipt. */}
      {receipt.is_proforma && (
        <div className="mt-3 pt-2.5 border-t border-dashed border-black/25 text-center text-[11px] font-semibold text-royal-700 print:text-black">
          {t('receipt.proformaNotice')}
        </div>
      )}

      <div className="text-center text-[11px] text-ink/50 mt-4">
        {store?.receipt_footer || t('receipt.thankYou')}
      </div>

      <div className="print-hide text-center mt-3">
        {receipt.is_proforma ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-ink/50">
            {t('receipt.proformaHint')}
          </span>
        ) : receipt.synced ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-royal-600">
            <CheckCircle2 size={12} /> {t('receipt.savedToServer')}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] text-amber-500">
            <Clock size={12} /> {t('receipt.savedLocally')}
          </span>
        )}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 text-[12px]">
      <span className="text-ink/60">{label}</span>
      <span>{value}</span>
    </div>
  );
}

/** Full-screen receipt with print/share actions. Used after checkout and on reprint. */
export function ReceiptModal({
  receipt,
  onClose,
  closeLabel,
  onEdit,
  editLabel,
}: {
  receipt: ReceiptData;
  onClose: () => void;
  closeLabel?: string;
  onEdit?: () => void;
  editLabel?: string;
}) {
  const { store } = useAuth();
  const t = useT();
  const [toast, setToast] = useState<string | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  async function handleShare() {
    if (!store) return;
    const message = await shareReceipt(receipt, store, t);
    if (message) {
      setToast(message);
      setTimeout(() => setToast(null), 2500);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-ink/50 flex items-end sm:items-center justify-center sm:p-4">
      <div className="bg-white w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl flex flex-col max-h-[92dvh]">
        <div className="print-hide flex items-center justify-between px-5 pt-4 pb-2 shrink-0">
          <div className="font-display font-bold text-royal-600">
            {receipt.is_proforma ? t('receipt.proformaTitle') : t('receipt.saleComplete')}
          </div>
          <button type="button" onClick={onClose} className="p-1.5 -mr-1.5 text-ink/40" aria-label={t('common.close')}>
            <X size={20} />
          </button>
        </div>

        <div ref={sheetRef} className="overflow-y-auto px-5 pb-2">
          <ReceiptSheet receipt={receipt} />
        </div>

        <div className="print-hide shrink-0 p-4 pb-safe grid grid-cols-2 gap-2 border-t border-black/5">
          <button onClick={() => printReceipt(sheetRef.current?.querySelector('.print-area'))} className="btn-ghost !py-3">
            <Printer size={16} /> {t('receipt.print')}
          </button>
          <button onClick={handleShare} className="btn-ghost !py-3">
            <Share2 size={16} /> {t('receipt.share')}
          </button>
          {onEdit && (
            <button type="button" onClick={onEdit} className="btn-secondary col-span-2 !py-2.5 text-sm">
              <Pencil size={15} /> {editLabel || (receipt.is_proforma ? t('proforma.editButton') : t('sales.editReceipt'))}
            </button>
          )}
          <button onClick={onClose} className="btn-primary col-span-2 !py-3.5 text-base">
            {/* The cart is untouched behind a quote, so say so rather than "Done". */}
            {receipt.is_proforma ? t('receipt.backToCart') : closeLabel ?? t('common.done')}
          </button>
        </div>

        {toast && (
          <div className="print-hide absolute bottom-28 left-1/2 -translate-x-1/2 bg-ink text-white text-xs rounded-full px-4 py-2 shadow-lg">
            {toast}
          </div>
        )}
      </div>
    </div>
  );
}
