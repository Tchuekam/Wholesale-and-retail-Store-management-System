let activeCurrency = 'XAF';
/** Drives date and number formatting. Kept in step with the chosen language. */
let activeLocale = 'en-GB';

export function setLocale(tag: string) {
  activeLocale = tag;
}

export function getLocale(): string {
  return activeLocale;
}

/** Currencies that are conventionally written without decimals. */
const ZERO_DECIMAL = new Set(['XAF', 'XOF', 'JPY', 'KRW', 'CLP', 'ISK', 'VND', 'UGX', 'RWF', 'GNF', 'KMF', 'DJF']);

/** Set once from the signed-in store so every screen agrees on the currency. */
export function setCurrency(code: string | null | undefined) {
  if (code) activeCurrency = code.toUpperCase();
}

export function getCurrency(): string {
  return activeCurrency;
}

export function formatMoney(amount: number | string, options: { compact?: boolean } = {}): string {
  const value = Number(amount) || 0;
  const zeroDecimal = ZERO_DECIMAL.has(activeCurrency);
  const digits = zeroDecimal ? 0 : 2;

  if (options.compact && Math.abs(value) >= 1_000_000) {
    return `${new Intl.NumberFormat(activeLocale, { maximumFractionDigits: 1 }).format(value / 1_000_000)}M ${activeCurrency}`;
  }
  if (options.compact && Math.abs(value) >= 10_000) {
    return `${new Intl.NumberFormat(activeLocale, { maximumFractionDigits: 0 }).format(Math.round(value / 1000))}k ${activeCurrency}`;
  }

  const formatted = new Intl.NumberFormat(activeLocale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(zeroDecimal ? Math.round(value) : value);

  return `${formatted} ${activeCurrency}`;
}

/** Money without the currency suffix — for dense tables where the unit is in the header. */
export function formatAmount(amount: number | string): string {
  const value = Number(amount) || 0;
  const digits = ZERO_DECIMAL.has(activeCurrency) ? 0 : 2;
  return new Intl.NumberFormat(activeLocale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

export function formatNumber(value: number | string, maximumFractionDigits = 2): string {
  return new Intl.NumberFormat(activeLocale, { maximumFractionDigits }).format(Number(value) || 0);
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(activeLocale, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(activeLocale, { hour: '2-digit', minute: '2-digit' });
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(activeLocale, { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatFullDateTime(iso: string): string {
  return new Date(iso).toLocaleString(activeLocale, {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Calendar date `YYYY-MM-DD` in local wall-clock time (NEVER UTC `.toISOString().slice(0, 10)`),
 * preventing midnight boundary shifts in Africa/Douala (UTC+1) and other non-UTC zones.
 */
export function localIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function daysAgoLocalIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return localIsoDate(d);
}

/**
 * Parse a calendar date without letting the timezone move it.
 * `new Date('2026-06-01')` is UTC midnight, which renders as 31 May anywhere
 * behind UTC — wrong for a value that was never a moment in time to begin with.
 */
function parseLocalDate(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return new Date(value);
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** Bucket label for a report series point. */
export function formatBucket(iso: string, group: 'day' | 'week' | 'month'): string {
  const d = parseLocalDate(iso);
  if (group === 'month') return d.toLocaleDateString(activeLocale, { month: 'short', year: '2-digit' });
  if (group === 'week') return `w/c ${d.toLocaleDateString(activeLocale, { day: '2-digit', month: 'short' })}`;
  return d.toLocaleDateString(activeLocale, { day: '2-digit', month: 'short' });
}

export function uuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export const PAYMENT_LABELS: Record<string, string> = {
  cash: 'Cash',
  momo: 'MTN MoMo',
  card: 'Card',
  credit: 'Credit',
  other: 'Other',
  // Orange Money is its own method, not an alias for MoMo — the owner
  // reconciles MTN and Orange revenue separately.
  om: 'Orange Money',
};

export function paymentLabel(method: string, t?: (key: any, vars?: any) => string): string {
  if (t) {
    if (method === 'cash') return t('payment.cash');
    if (method === 'momo') return t('payment.momo');
    if (method === 'om') return t('payment.om');
    if (method === 'card') return t('payment.card');
    if (method === 'credit') return t('payment.credit');
    if (method === 'other') return t('payment.other');
  }
  return PAYMENT_LABELS[method] ?? method.toUpperCase();
}
