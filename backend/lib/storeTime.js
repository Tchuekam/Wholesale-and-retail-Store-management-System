/**
 * The store's own calendar.
 *
 * "Today", "overdue" and daily totals follow the shop's wall clock, not the
 * clock of the server or of the database session (a cloud database runs in
 * UTC, an hour behind Douala). Set REPORT_TZ to the store's IANA time zone.
 */
const RAW_TZ = process.env.REPORT_TZ || 'Africa/Douala';

function resolveValidTimeZone(raw) {
  const candidate = String(raw || '').trim();
  if (!/^[A-Za-z0-9_+\-/]{1,64}$/.test(candidate)) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    console.warn(`[storeTime] Invalid REPORT_TZ "${candidate}" — falling back to UTC`);
    return 'UTC';
  }
}

// Validated against IANA runtime zones and strict character allowlist so it is
// safe for both Intl formatting and PostgreSQL AT TIME ZONE interpolation.
const STORE_TZ = resolveValidTimeZone(RAW_TZ);

/** SQL for today's date in the store. */
const sqlStoreToday = () => `(now() AT TIME ZONE '${STORE_TZ}')::date`;

/** Today's date in the store, as YYYY-MM-DD. */
function storeToday(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: STORE_TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

module.exports = { STORE_TZ, sqlStoreToday, storeToday };
