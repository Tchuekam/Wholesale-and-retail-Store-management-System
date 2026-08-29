/**
 * MAGIDA — Canonical Event Taxonomy
 *
 * The ONLY place event names are defined.
 * No developer should ever type a raw event string anywhere in the codebase.
 *
 * Usage:
 *   import { MagidaEvent } from './events';
 *   track(MagidaEvent.SALE_COMPLETED, { total, item_count });
 *
 * Rules:
 *   - snake_case, dot-namespaced where useful
 *   - Past tense for actions that completed
 *   - Present tense for in-progress states
 *   - Never embed PII in event names
 */

export const MagidaEvent = {
  // ── Application Lifecycle ─────────────────────────────────────────────────
  /** First ever app open on this device. Fires once per install. */
  APP_INSTALLED: 'app_installed',
  /** Every subsequent app open (not first). */
  APP_OPENED: 'app_opened',
  /** App moved to background (Page Visibility API: hidden). */
  APP_BACKGROUNDED: 'app_backgrounded',
  /** App returned from background. */
  APP_FOREGROUNDED: 'app_foregrounded',
  /** A new version was successfully loaded (version changed since last open). */
  APP_UPDATED: 'app_updated',
  /** Update was available but failed to apply. */
  APP_UPDATE_FAILED: 'app_update_failed',
  /** Web bundle hotfix was downloaded and applied. */
  WEB_BUNDLE_UPDATED: 'web_bundle_updated',

  // ── Session ───────────────────────────────────────────────────────────────
  /** Session opened — fires immediately on app load. */
  SESSION_STARTED: 'session_started',
  /**
   * Session closed — fires on pagehide, visibilityhidden, beforeunload.
   * May not fire on mobile OS kill. Recovered session duration is best-effort.
   */
  SESSION_ENDED: 'session_ended',

  // ── Authentication ────────────────────────────────────────────────────────
  LOGIN_STARTED: 'login_started',
  LOGIN_SUCCESS: 'login_success',
  LOGIN_FAILED: 'login_failed',
  /** Explicit logout by user action. */
  LOGOUT: 'logout',
  /** PIN authentication success (seller or admin). */
  PIN_SUCCESS: 'pin_success',
  PIN_FAILED: 'pin_failed',

  // ── Navigation / Screen ───────────────────────────────────────────────────
  /**
   * Fires on every meaningful route change.
   * Props: screen, previous_screen, navigation_method, duration_on_previous_screen_ms
   */
  SCREEN_VIEWED: 'screen_viewed',

  // ── Device Pairing ────────────────────────────────────────────────────────
  PAIRING_STARTED: 'pairing_started',
  PAIRING_QR_SCANNED: 'pairing_qr_scanned',
  PAIRING_SUCCESS: 'pairing_success',
  PAIRING_FAILED: 'pairing_failed',

  // ── Sales / POS ───────────────────────────────────────────────────────────
  /** First item added to an empty cart. */
  SALE_STARTED: 'sale_started',
  SALE_ITEM_ADDED: 'sale_item_added',
  SALE_DISCOUNT_APPLIED: 'sale_discount_applied',
  SALE_COMPLETED: 'sale_completed',
  /** Cart was deliberately cleared before completion. */
  SALE_CANCELLED: 'sale_cancelled',
  /** Sale failed to record (storage or sync error). */
  SALE_FAILED: 'sale_failed',

  // ── Sync ─────────────────────────────────────────────────────────────────
  SYNC_STARTED: 'sync_started',
  SYNC_COMPLETED: 'sync_completed',
  SYNC_FAILED: 'sync_failed',
  /** Offline telemetry events successfully flushed to PostHog. */
  TELEMETRY_FLUSHED: 'telemetry_flushed',

  // ── AI Copilot ───────────────────────────────────────────────────────────
  COPILOT_OPENED: 'copilot_opened',
  /** Props: query_length (chars), NOT the query content */
  COPILOT_QUERY: 'copilot_query',
  /** Props: response_time_ms, model, token_count_hint (if available) */
  COPILOT_RESPONSE: 'copilot_response',
  COPILOT_FAILED: 'copilot_failed',

  // ── Reports ───────────────────────────────────────────────────────────────
  REPORT_OPENED: 'report_opened',
  REPORT_GENERATED: 'report_generated',
  REPORT_EXPORTED: 'report_exported',
  REPORT_FAILED: 'report_failed',

  // ── Inventory ────────────────────────────────────────────────────────────
  INVENTORY_OPENED: 'inventory_opened',
  INVENTORY_ADJUSTED: 'inventory_adjusted',

  // ── Products ─────────────────────────────────────────────────────────────
  PRODUCT_CREATED: 'product_created',
  PRODUCT_UPDATED: 'product_updated',
  PRODUCT_DELETED: 'product_deleted',

  // ── Customers ────────────────────────────────────────────────────────────
  CUSTOMER_CREATED: 'customer_created',
  CUSTOMER_VIEWED: 'customer_viewed',
  LOYALTY_REDEEMED: 'loyalty_redeemed',

  // ── Broadcasts ───────────────────────────────────────────────────────────
  BROADCAST_VIEWED: 'broadcast_viewed',
  BROADCAST_CLICKED: 'broadcast_clicked',
  BROADCAST_DISMISSED: 'broadcast_dismissed',

  // ── Updates ──────────────────────────────────────────────────────────────
  UPDATE_AVAILABLE: 'update_available',
  UPDATE_ACCEPTED: 'update_accepted',
  UPDATE_DISMISSED: 'update_dismissed',
  UPDATE_DOWNLOAD_STARTED: 'update_download_started',
  UPDATE_DOWNLOAD_COMPLETED: 'update_download_completed',
  UPDATE_INSTALL_SUCCESS: 'update_install_success',
  UPDATE_INSTALL_FAILED: 'update_install_failed',

  // ── Errors & Crashes ─────────────────────────────────────────────────────
  /** A React error boundary caught an unhandled render error. */
  APP_ERROR: 'app_error',
  /** An unhandled JS exception was caught by window.onerror. */
  JS_ERROR: 'js_error',
  /** An unhandled Promise rejection was caught. */
  PROMISE_REJECTION: 'promise_rejection',
  /** An API call failed (5xx or network error). */
  API_ERROR: 'api_error',
  SYNC_ERROR: 'sync_error',
  QR_SCAN_FAILED: 'qr_scan_failed',

  // ── Performance ──────────────────────────────────────────────────────────
  /** Time from script load to app interactive (first meaningful paint). */
  PERF_STARTUP: 'perf_startup',
  /** API call that exceeded the warning threshold (>200ms). */
  PERF_API_CALL: 'perf_api_call',
  /** Screen mount to interactive state. */
  PERF_SCREEN_LOAD: 'perf_screen_load',
  /** Full sync cycle duration. */
  PERF_SYNC_DURATION: 'perf_sync_duration',

  // ── Experiments / A/B ────────────────────────────────────────────────────
  /** User was exposed to an experiment variant. */
  EXPERIMENT_EXPOSED: 'experiment_exposed',

  // ── Remote Config / Feature Flags ────────────────────────────────────────
  /** A feature was blocked by a kill switch. Useful for understanding impact. */
  FEATURE_BLOCKED: 'feature_blocked',
  /** Maintenance mode was shown to the user. */
  MAINTENANCE_SHOWN: 'maintenance_shown',
} as const;

export type MagidaEventName = (typeof MagidaEvent)[keyof typeof MagidaEvent];

// ─── Screen name registry ─────────────────────────────────────────────────────
// Use these constants when firing SCREEN_VIEWED to ensure consistency.

export const Screen = {
  DASHBOARD: 'dashboard',
  POS: 'pos',
  MY_SALES: 'my_sales',
  SELLER_SETTINGS: 'seller_settings',
  PRODUCTS: 'products',
  INVENTORY: 'inventory',
  SALES_HISTORY: 'sales_history',
  REPORTS: 'reports',
  COPILOT: 'copilot',
  PURCHASING: 'purchasing',
  CUSTOMERS: 'customers',
  SELLERS: 'sellers',
  CONNECTION_CENTER: 'connection_center',
  BACKUP_RESTORE: 'backup_restore',
  SETTINGS: 'settings',
  COMMAND_CENTER: 'command_center',
  LOGIN: 'login',
  WELCOME: 'welcome',
  SETUP: 'setup',
  UNKNOWN: 'unknown',
} as const;

export type ScreenName = (typeof Screen)[keyof typeof Screen];

// ─── Route → Screen mapping ───────────────────────────────────────────────────

export function routeToScreen(pathname: string): ScreenName {
  if (pathname === '/admin' || pathname === '/admin/') return Screen.DASHBOARD;
  if (pathname.startsWith('/admin/products')) return Screen.PRODUCTS;
  if (pathname.startsWith('/admin/inventory')) return Screen.INVENTORY;
  if (pathname.startsWith('/admin/sales')) return Screen.SALES_HISTORY;
  if (pathname.startsWith('/admin/reports')) return Screen.REPORTS;
  if (pathname.startsWith('/admin/copilot')) return Screen.COPILOT;
  if (pathname.startsWith('/admin/purchasing')) return Screen.PURCHASING;
  if (pathname.startsWith('/admin/customers')) return Screen.CUSTOMERS;
  if (pathname.startsWith('/admin/sellers')) return Screen.SELLERS;
  if (pathname.startsWith('/admin/connection')) return Screen.CONNECTION_CENTER;
  if (pathname.startsWith('/admin/backup')) return Screen.BACKUP_RESTORE;
  if (pathname.startsWith('/admin/settings')) return Screen.SETTINGS;
  if (pathname.startsWith('/admin/command-center')) return Screen.COMMAND_CENTER;
  if (pathname.startsWith('/pos/my-sales')) return Screen.MY_SALES;
  if (pathname.startsWith('/pos/settings')) return Screen.SELLER_SETTINGS;
  if (pathname.startsWith('/pos')) return Screen.POS;
  if (pathname.startsWith('/login')) return Screen.LOGIN;
  if (pathname.startsWith('/welcome')) return Screen.WELCOME;
  if (pathname.startsWith('/setup')) return Screen.SETUP;
  return Screen.UNKNOWN;
}
