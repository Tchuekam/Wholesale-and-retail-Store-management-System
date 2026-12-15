export type PageId =
  | 'overview'
  | 'stores'
  | 'users'
  | 'sessions'
  | 'remote'
  | 'broadcasts'
  | 'health'
  | 'audit';

export type StoreDataSection =
  | 'sales'
  | 'products'
  | 'customers'
  | 'users'
  | 'devices'
  | 'expenses'
  | 'suppliers'
  | 'purchase_orders'
  | 'audit_logs';

export interface AdminIdentity {
  email: string;
  name: string;
  auth_method?: string;
}

export interface ServerDiagnostics {
  version: string;
  versionCode: number;
  commit: string;
  environment: string;
  uptime_seconds: number;
  database: {
    status: string;
    latencyMs: number;
  };
  server_time: string;
}

export interface OverviewResponse {
  period_days: number;
  stores: {
    total_stores: number;
    active_stores: number;
    suspended_stores: number;
    configured_stores: number;
  };
  users: {
    total_users: number;
    active_users: number;
    disabled_users: number;
    preset_count: number;
  };
  clients: {
    total_clients: number;
    online_now: number;
    active_24h: number;
    blocked_clients: number;
    online_mobile: number;
    online_web: number;
  };
  devices: {
    total_devices: number;
    active_devices: number;
    revoked_devices: number;
    online_devices: number;
  };
  catalog: {
    active_products: number;
    total_customers: number;
  };
  financials: {
    revenue_today: number;
    sales_today: number;
    revenue_7d: number;
    sales_7d: number;
    revenue_period: number;
    sales_period: number;
    revenue_all_time: number;
    sales_all_time: number;
    expenses_period: number;
    expenses_all_time: number;
    avg_order_value: number;
  };
  downloads_period: number;
  errors_7d: number;
  daily_series: { date: string; revenue: number; sales_count: number }[];
  platform_breakdown: { platform: string; total: number; online_now: number; active_24h: number }[];
  version_breakdown: { version: string; count: number }[];
  top_stores: {
    id: number;
    name: string;
    currency: string;
    status: string;
    plan: string;
    revenue_period: number;
    sales_period: number;
    revenue_all_time: number;
    users_count: number;
    online_clients: number;
  }[];
  recent_activity: AuditLogEntry[];
  as_of: string;
}

export interface StoreSummary {
  id: number;
  name: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  currency: string;
  status: 'active' | 'suspended';
  suspended_reason: string | null;
  plan: string;
  notes: string | null;
  setup_completed: boolean;
  allow_open_seller_entry: boolean;
  loyalty_enabled: boolean;
  created_at: string;
  owner_name: string | null;
  owner_email: string | null;
  users_count: number;
  devices_count: number;
  online_clients: number;
  total_clients: number;
  products_count: number;
  customers_count: number;
  sales_30d: number;
  revenue_30d: number;
  revenue_total: number;
  last_sale_at: string | null;
  last_client_seen: string | null;
}

export interface StoreDetailResponse {
  store: StoreSummary & {
    receipt_footer?: string | null;
    momo_number?: string | null;
    om_number?: string | null;
  };
  metrics: {
    revenue_today: number;
    sales_today: number;
    revenue_7d: number;
    sales_7d: number;
    revenue_30d: number;
    sales_30d: number;
    revenue_all_time: number;
    sales_all_time: number;
    gross_profit_30d: number;
    net_profit_30d: number;
    expenses_30d: number;
    expenses_all_time: number;
    inventory_cost_value: number;
    inventory_retail_value: number;
    product_count: number;
  };
  counts: {
    users_count: number;
    devices_count: number;
    clients_count: number;
    online_clients_count: number;
    customers_count: number;
    suppliers_count: number;
    purchase_orders_count: number;
    expenses_count: number;
  };
  low_stock: {
    id: number;
    name: string;
    sku: string | null;
    stock_quantity: number;
    low_stock_threshold: number;
    unit: string;
  }[];
  payment_methods_30d: { payment_method: string; sales_count: number; revenue: number }[];
  daily_trend_14d: { date: string; revenue: number; sales_count: number }[];
}

export interface GlobalUser {
  id: number;
  store_id: number;
  store_name: string | null;
  store_currency: string | null;
  store_status: string | null;
  name: string;
  email: string;
  role: 'admin' | 'manager' | 'seller';
  active: boolean;
  max_discount_percent: number;
  last_login_at: string | null;
  pin_set_at: string | null;
  pin_locked_until: string | null;
  is_passwordless: boolean;
  is_preset: boolean;
  created_at: string;
  has_pin: boolean;
  has_password: boolean;
  sales_count_30d: number;
  revenue_30d: number;
  is_online: boolean;
  online_platform: string | null;
  last_client_seen: string | null;
}

export interface ClientSession {
  id: number;
  install_id: string;
  device_id: string | null;
  session_id: string | null;
  store_id: number | null;
  store_name: string | null;
  store_status: string | null;
  user_id: number | null;
  user_name: string | null;
  user_role: string | null;
  platform: 'desktop_web' | 'mobile_web' | 'android_native';
  app_version: string | null;
  commit_hash: string | null;
  current_screen: string | null;
  language: string | null;
  timezone: string | null;
  screen_resolution: string | null;
  user_agent: string | null;
  ip_address: string | null;
  online: boolean;
  pending_sync_count: number;
  error_count_24h: number;
  health_score: number;
  blocked: boolean;
  blocked_reason: string | null;
  first_seen_at: string;
  last_seen_at: string;
  live_status: 'online' | 'recent' | 'stale' | 'offline' | 'blocked';
}

export interface FleetDevice {
  id: number;
  device_id: string;
  store_id: number;
  store_name: string | null;
  device_name: string;
  device_type: string;
  status: 'active' | 'revoked';
  ip_address: string | null;
  app_version: string | null;
  install_id: string | null;
  paired_at: string;
  last_seen_at: string | null;
  live_status: 'online' | 'recent' | 'stale' | 'offline' | 'revoked';
}

export interface RemoteConfigData {
  maintenance_mode: boolean;
  maintenance_message: string;
  maintenance_start: string | null;
  maintenance_end: string | null;
  maintenance_allowed_roles: string[];
  force_update_min_version: string | null;
  web_bundle_channel: 'production' | 'beta' | 'staging';
  disable_copilot: boolean;
  disable_loyalty: boolean;
  allow_new_registrations: boolean;
  sync_interval_ms: number;
  api_timeout_ms: number;
  max_offline_days: number;
  heartbeat_interval_ms: number;
}

export interface AppControlData {
  mode: 'free' | 'freemium' | 'paid_enforced';
  allow_offline_days: number;
  paywall_title: string;
  paywall_message: string;
  paywall_url: string;
  features: {
    ai_copilot: boolean;
    multi_till_sync: boolean;
    cloud_backup: boolean;
    unlimited_products: boolean;
    unlimited_sales: boolean;
    visual_counter: boolean;
    loyalty: boolean;
  };
}

export interface BroadcastItem {
  id: number;
  title: string;
  message: string;
  badge: string;
  type: 'banner' | 'modal' | 'ticker';
  target_platform: 'all' | 'web' | 'mobile';
  target_store_id: number | null;
  target_store_name?: string | null;
  cta_label: string | null;
  cta_url: string | null;
  is_active: boolean;
  start_at: string;
  expires_at: string;
  impressions_count: number;
  clicks_count: number;
  created_by: string | null;
  created_at: string;
}

export interface ErrorsResponse {
  period_days: number;
  total_errors: number;
  by_type: { error_type: string; count: number }[];
  by_platform: { platform: string; count: number }[];
  by_version: { app_version: string; count: number }[];
  by_store: { store_id: number | null; store_name: string; count: number }[];
  top_errors: {
    fingerprint: string;
    error_type: string;
    error_message: string;
    occurrences: number;
    last_seen: string;
    affected_stores: number;
  }[];
  recent_errors: {
    id: number;
    error_id: string;
    install_id: string | null;
    device_id: string | null;
    store_id: number | null;
    store_name: string | null;
    app_version: string | null;
    platform: string | null;
    screen: string | null;
    error_type: string;
    error_message: string;
    created_at: string;
  }[];
}

export interface DownloadsResponse {
  period_days: number;
  total_downloads: number;
  by_version: { version: string; count: number }[];
  by_source: { source: string; count: number }[];
  by_platform: { platform: string; count: number }[];
  by_channel: { channel: string; count: number }[];
  by_day: { date: string; count: number }[];
}

export interface AuditLogEntry {
  scope: 'platform' | 'store';
  id: number;
  actor: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  store_id: number | null;
  store_name: string | null;
  details: any;
  ip_address?: string | null;
  created_at: string;
}
