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

/**
 * Building an Intl formatter costs far more than using one: on a low-end phone
 * a sales grid that built one per price spent most of each render doing it.
 * One formatter is kept per locale and option set (a handful in practice).
 */
const formatters = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();

function numberFormatter(minimumFractionDigits: number | undefined, maximumFractionDigits: number): Intl.NumberFormat {
  const key = `n|${activeLocale}|${minimumFractionDigits ?? ''}|${maximumFractionDigits}`;
  let formatter = formatters.get(key) as Intl.NumberFormat | undefined;
  if (!formatter) {
    formatter = new Intl.NumberFormat(activeLocale, { minimumFractionDigits, maximumFractionDigits });
    formatters.set(key, formatter);
  }
  return formatter;
}

/**
 * French groups thousands with a narrow no-break space (U+202F). The display
 * font has no glyph for it, so "416 180" rendered as "416180" in large figures,
 * and receipt printers without the glyph print a box. A regular no-break space
 * keeps the grouping visible everywhere and still never wraps.
 */
const NARROW_NBSP = /\u202F/g;

function numberFormat(minimumFractionDigits: number | undefined, maximumFractionDigits: number) {
  const formatter = numberFormatter(minimumFractionDigits, maximumFractionDigits);
  return { format: (value: number) => formatter.format(value).replace(NARROW_NBSP, '\u00A0') };
}

function dateFormat(name: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `d|${activeLocale}|${name}`;
  let formatter = formatters.get(key) as Intl.DateTimeFormat | undefined;
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(activeLocale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}

/** Placeholder for a timestamp that does not parse (Intl would throw on it). */
const NO_DATE = '\u2014';

function formatDateWith(value: Date, name: string, options: Intl.DateTimeFormatOptions): string {
  return Number.isNaN(value.getTime()) ? NO_DATE : dateFormat(name, options).format(value);
}

export function formatMoney(amount: number | string, options: { compact?: boolean } = {}): string {
  const value = Number(amount) || 0;
  const zeroDecimal = ZERO_DECIMAL.has(activeCurrency);
  const digits = zeroDecimal ? 0 : 2;

  if (options.compact && Math.abs(value) >= 1_000_000) {
    return `${numberFormat(undefined, 1).format(value / 1_000_000)}M ${activeCurrency}`;
  }
  if (options.compact && Math.abs(value) >= 10_000) {
    return `${numberFormat(undefined, 0).format(Math.round(value / 1000))}k ${activeCurrency}`;
  }

  const formatted = numberFormat(digits, digits).format(zeroDecimal ? Math.round(value) : value);
  return `${formatted} ${activeCurrency}`;
}

/** Money without the currency suffix — for dense tables where the unit is in the header. */
export function formatAmount(amount: number | string): string {
  const value = Number(amount) || 0;
  const digits = ZERO_DECIMAL.has(activeCurrency) ? 0 : 2;
  return numberFormat(digits, digits).format(value);
}

export function formatNumber(value: number | string, maximumFractionDigits = 2): string {
  return numberFormat(undefined, maximumFractionDigits).format(Number(value) || 0);
}

export function formatDateTime(iso: string): string {
  return formatDateWith(new Date(iso), 'dateTime', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function formatTime(iso: string): string {
  return formatDateWith(new Date(iso), 'time', { hour: '2-digit', minute: '2-digit' });
}

/** A calendar day (YYYY-MM-DD) is that day where the reader is, not midnight UTC. */
const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatDate(iso: string): string {
  const day = CALENDAR_DAY.exec(iso);
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(iso);
  return formatDateWith(date, 'date', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatFullDateTime(iso: string): string {
  return formatDateWith(new Date(iso), 'fullDateTime', {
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
  if (group === 'month') return formatDateWith(d, 'bucketMonth', { month: 'short', year: '2-digit' });
  if (group === 'week') return `w/c ${formatDateWith(d, 'bucketDay', { day: '2-digit', month: 'short' })}`;
  return formatDateWith(d, 'bucketDay', { day: '2-digit', month: 'short' });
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

/**
 * Upper-cases only the first letter, the way a sentence starts. CSS
 * `capitalize` upper-cases every word, which is wrong in French
 * ("Dimanche 20 Décembre") and in most languages but English titles.
 */
export function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toLocaleUpperCase(getLocale()) + text.slice(1);
}
