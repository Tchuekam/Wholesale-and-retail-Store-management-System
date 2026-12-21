/**
 * The store's own calendar.
 *
 * "Today", "overdue" and daily totals follow the shop's wall clock, not the
 * clock of the server or of the database session (a cloud database runs in
 * UTC, an hour behind Douala). Set REPORT_TZ to the store's IANA time zone.
 */
const RAW_TZ = process.env.REPORT_TZ || 'Africa/Douala';

// Only characters that occur in IANA names, so the value is safe to place in SQL.
const STORE_TZ = /^[A-Za-z0-9_+\-/]{1,64}$/.test(RAW_TZ) ? RAW_TZ : 'UTC';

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
