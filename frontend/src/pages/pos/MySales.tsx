import React, { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CheckCircle2,
  Clock,
  ChevronRight,
  Receipt as ReceiptIcon,
  AlertCircle,
  Wallet,
  ShoppingBag,
  UploadCloud,
} from 'lucide-react';
import { db, type QueuedSale } from '../../db/dexie';
import { useAuth } from '../../lib/auth';
import { useT } from '../../lib/i18n';
import { formatMoney, formatNumber, formatTime, formatDate, paymentLabel, localIsoDate } from '../../lib/format';
import { ReceiptModal } from '../../components/Receipt';
import { Card, EmptyState, RoyalPanel } from '../../components/ui/Surface';
import type { ReceiptData } from '../../lib/receipt';

function toReceipt(sale: QueuedSale): ReceiptData {
  return {
    receipt_number: sale.receipt_number || sale.local_id.slice(0, 8).toUpperCase(),
    created_at: sale.created_at,
    seller_name: sale.seller_name,
    customer_name: sale.customer_name,
    customer_phone: sale.customer_phone,
    items: sale.items.map((i) => ({
      product_name: i.product_name,
      quantity: i.quantity,
      unit_price: i.unit_price,
      subtotal: i.subtotal,
    })),
    subtotal: sale.subtotal ?? sale.total,
    discount: sale.discount ?? 0,
    total: sale.total,
    payment_method: sale.payment_method,
    amount_paid: sale.amount_paid,
    change: Math.max(0, sale.amount_paid - sale.total),
    synced: sale.status === 'synced',
  };
}

/** Group by calendar day (local YYYY-MM-DD) so headers match `today = localIsoDate()`. */
function groupByDay(sales: QueuedSale[]) {
  const groups = new Map<string, QueuedSale[]>();
  for (const sale of sales) {
    const key = localIsoDate(new Date(sale.created_at));
    const bucket = groups.get(key);
    if (bucket) bucket.push(sale);
    else groups.set(key, [sale]);
  }
  return [...groups.entries()];
}

/** Two letters is enough for the header to read as "this till, this person". */
function initials(name: string | undefined): string {
  if (!name) return '';
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? '')
    .join('')
    .toUpperCase();
}

export default function MySales() {
  const { user } = useAuth();
  const t = useT();
  const [selected, setSelected] = useState<QueuedSale | null>(null);

  // Reads straight from the device, so history is available with no connection.
  // A till is shared between shifts, so show only this seller's own sales — the
  // previous shift's queue is still there and still syncing under their name.
  const sales = useLiveQuery(
    async () => {
      const all = await db.salesQueue.orderBy('created_at').reverse().toArray();
      return user ? (all || []).filter((s) => s && s.seller_id === user.id) : (all || []);
    },
    [user?.id]
  );

  const loading = sales === undefined;
  const today = localIsoDate();
  const todaySales = (sales ?? []).filter((s) => s && s.created_at && localIsoDate(new Date(s.created_at)) === today);
  const totalToday = todaySales.reduce((sum, s) => sum + (Number(s?.total) || 0), 0);
  const pendingToday = todaySales.filter((s) => s && (s.status === 'pending' || s.status === 'error')).length;
  // Units, not lines — a seller counts what left the shelf, and weighed goods
  // can be fractional.
  const itemsToday = todaySales.reduce((n, s) => n + (s?.items || []).reduce((q, i) => q + (Number(i?.quantity) || 0), 0), 0);

  return (
    <div className="h-full overflow-y-auto overscroll-contain bg-canvas">
      <div className="p-4 sm:p-5 max-w-2xl mx-auto pb-safe">
        <header className="flex items-center gap-3 mb-4 px-0.5">
          <div className="w-11 h-11 rounded-2xl bg-royal-50 text-royal-600 font-display font-extrabold text-sm flex items-center justify-center shrink-0">
            {initials(user?.name)}
          </div>
          <div className="min-w-0">
            <h1 className="page-title truncate leading-tight">{user?.name}</h1>
            <p className="page-subtitle">{formatDate(new Date().toISOString())}</p>
          </div>
        </header>

        <RoyalPanel className="p-5 sm:p-6">
          <div className="flex items-center gap-2 text-white/70">
            <Wallet size={14} />
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em]">{t('mySales.soldToday')}</span>
          </div>
          <div className="font-display font-extrabold tabular-nums tracking-tight leading-none text-[30px] sm:text-4xl mt-2.5 break-words">
            {loading ? (
              <span className="inline-block align-middle h-7 sm:h-9 w-44 max-w-full rounded-xl bg-white/20 animate-pulse" />
            ) : (
              formatMoney(totalToday)
            )}
          </div>
          <div className="mt-5 pt-4 border-t border-white/15 flex items-center gap-2.5">
            <ReceiptIcon size={16} className="text-white/60 shrink-0" />
            <span className="text-sm text-white/75 truncate">{t('mySales.transactions')}</span>
            <span className="ml-auto font-display font-bold text-lg tabular-nums leading-none">
              {loading ? (
                <span className="inline-block align-middle h-4 w-8 rounded-md bg-white/20 animate-pulse" />
              ) : (
                todaySales.length
              )}
            </span>
          </div>
        </RoyalPanel>

        <div className="grid grid-cols-2 gap-3 mt-3">
          <Card className="p-4">
            <div className="w-9 h-9 rounded-xl bg-royal-50 text-royal-600 flex items-center justify-center mb-2.5">
              <ShoppingBag size={16} />
            </div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">{t('dash.itemsSold')}</div>
            <div className="stat-value text-ink-900 mt-0.5">
              {loading ? <span className="inline-block h-5 w-12 rounded-md bg-royal-100/80 animate-pulse" /> : formatNumber(itemsToday)}
            </div>
          </Card>

          <Card className="p-4">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center mb-2.5 ${
                pendingToday > 0 ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success'
              }`}
            >
              <UploadCloud size={16} />
            </div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">{t('sync.pending')}</div>
            <div className="stat-value text-ink-900 mt-0.5">
              {loading ? <span className="inline-block h-5 w-12 rounded-md bg-royal-100/80 animate-pulse" /> : pendingToday}
            </div>
          </Card>
        </div>

        {pendingToday > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-2xl bg-warning-soft text-warning px-3.5 py-3 text-xs font-medium">
            <Clock size={14} className="shrink-0 mt-px" />
            <span>{t('mySales.pendingNotice', { count: pendingToday })}</span>
          </div>
        )}

        <div className="mt-6">
          {sales === undefined ? (
            <div role="status" aria-live="polite">
              <span className="sr-only">{t('common.loading')}</span>
              <LoadingRows />
            </div>
          ) : sales.length === 0 ? (
            <Card>
              <EmptyState
                icon={ReceiptIcon}
                title={t('mySales.emptyTitle')}
                body={t('mySales.emptyBody')}
              />
            </Card>
          ) : (
            <div className="space-y-5">
              {groupByDay(sales).map(([day, daySales]) => (
                <section key={day}>
                  <div className="flex items-baseline justify-between gap-3 px-1 mb-2">
                    <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-400 truncate">
                      {day === today ? t('common.today') : formatDate(daySales[0].created_at)}
                    </h2>
                    <span className="text-xs font-semibold text-ink-500 tabular-nums shrink-0">
                      {formatMoney(daySales.reduce((s, x) => s + x.total, 0))}
                    </span>
                  </div>

                  <Card className="overflow-hidden divide-y divide-royal-100/70">
                    {daySales.map((sale) => (
                      <button
                        key={sale.local_id}
                        onClick={() => setSelected(sale)}
                        className="w-full flex items-center gap-3 px-3.5 py-3 min-h-[64px] text-left transition active:bg-royal-50/70"
                      >
                        <div className="w-10 h-10 rounded-xl bg-royal-50 text-royal-500 flex items-center justify-center shrink-0">
                          <ReceiptIcon size={16} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-sm text-ink-900 truncate">
                            {sale.receipt_number || sale.local_id.slice(0, 8).toUpperCase()}
                          </div>
                          <div className="text-xs text-ink-400 truncate mt-0.5">
                            {formatTime(sale.created_at)} ·{' '}
                            {t(sale.items.length === 1 ? 'common.itemsOne' : 'common.itemsMany', { count: sale.items.length })} ·{' '}
                            {paymentLabel(sale.payment_method, t)}
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-1.5 shrink-0">
                          <div className="font-display font-bold text-sm text-ink-900 tabular-nums">
                            {formatMoney(sale.total)}
                          </div>
                          <SyncBadge sale={sale} />
                        </div>
                        <ChevronRight size={16} className="text-ink-300 shrink-0" />
                      </button>
                    ))}
                  </Card>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>

      {selected && (
        <ReceiptModal receipt={toReceipt(selected)} onClose={() => setSelected(null)} closeLabel={t('common.close')} />
      )}
    </div>
  );
}

/**
 * Placeholders shaped like the rows they stand in for. A first read of the
 * device database is fast but not instant, and a blank panel on a phone reads
 * as "no sales" rather than "not loaded yet".
 */
function LoadingRows() {
  return (
    <Card className="overflow-hidden divide-y divide-royal-100/70 animate-pulse">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex items-center gap-3 px-3.5 py-3 min-h-[64px]">
          <div className="w-10 h-10 rounded-xl bg-royal-50 shrink-0" />
          <div className="flex-1 min-w-0 space-y-2">
            <div className="h-3 w-24 rounded-full bg-royal-100/80" />
            <div className="h-2.5 w-36 max-w-full rounded-full bg-royal-50" />
          </div>
          <div className="h-3.5 w-14 rounded-full bg-royal-100/80 shrink-0" />
        </div>
      ))}
    </Card>
  );
}

function SyncBadge({ sale }: { sale: QueuedSale }) {
  const t = useT();
  if (sale.status === 'synced') {
    return (
      <span className="badge-success">
        <CheckCircle2 size={12} /> {t('mySales.synced')}
      </span>
    );
  }
  // Repeated failures or parked error status deserve a louder colour so the
  // cashier knows attention is needed — the sale is still safely stored locally.
  if (sale.status === 'error' || (sale.attempts ?? 0) > 2) {
    return (
      <span className="badge-danger" title={sale.last_error ?? ''}>
        <AlertCircle size={12} /> {t('mySales.retrying')}
      </span>
    );
  }
  return (
    <span className="badge-warning">
      <Clock size={12} /> {t('mySales.pending')}
    </span>
  );
}
