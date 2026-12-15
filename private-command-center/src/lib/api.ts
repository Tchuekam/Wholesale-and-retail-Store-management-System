import type {
  AdminIdentity,
  AppControlData,
  AuditLogEntry,
  BroadcastItem,
  ClientSession,
  DownloadsResponse,
  ErrorsResponse,
  FleetDevice,
  GlobalUser,
  OverviewResponse,
  RemoteConfigData,
  ServerDiagnostics,
  StoreDataSection,
  StoreDetailResponse,
  StoreSummary,
} from '../types';

const HUB_URL_KEY = 'magida_cc_hub_url';
const TOKEN_KEY = 'magida_cc_token';

export function getDefaultHubUrl(): string {
  try {
    const saved = localStorage.getItem(HUB_URL_KEY);
    if (saved) return saved.replace(/\/+$/, '');
  } catch {}
  if (typeof window !== 'undefined') {
    const { pathname, origin, port } = window.location;
    if (pathname.startsWith('/command-center')) {
      return origin;
    }
    if (port && port !== '5174' && port !== '5173') {
      return origin;
    }
  }
  return 'http://localhost:4000';
}

export function saveHubUrl(url: string): string {
  const clean = url.trim().replace(/\/+$/, '');
  try {
    if (clean) localStorage.setItem(HUB_URL_KEY, clean);
  } catch {}
  return clean;
}

export function getStoredToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function saveStoredToken(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {}
}

export class CommandCenterApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let unauthorizedHandler: (() => void) | null = null;
export function onUnauthorized(fn: (() => void) | null) {
  unauthorizedHandler = fn;
}

async function ccRequest<T>(path: string, init: RequestInit = {}, hubOverride?: string): Promise<T> {
  const base = (hubOverride || getDefaultHubUrl()).replace(/\/+$/, '');
  const token = getStoredToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  let res: Response;
  try {
    res = await fetch(`${base}/api/command-center${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers || {}),
      },
    });
  } catch (err: any) {
    clearTimeout(timer);
    throw new CommandCenterApiError(
      err?.name === 'AbortError' ? 'Hub server timed out' : 'Unable to reach Magida Hub server',
      0
    );
  } finally {
    clearTimeout(timer);
  }

  let body: any = null;
  try {
    body = await res.json();
  } catch {}

  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/login')) {
      unauthorizedHandler?.();
    }
    throw new CommandCenterApiError(body?.error || `Request failed (${res.status})`, res.status);
  }

  return body as T;
}

export const ccApi = {
  login: (
    payload: { email?: string; password?: string; access_key?: string },
    hubUrl?: string
  ) =>
    ccRequest<{ ok: boolean; token: string; admin: AdminIdentity }>(
      '/auth/login',
      { method: 'POST', body: JSON.stringify(payload) },
      hubUrl
    ),

  logout: () => ccRequest<{ ok: boolean }>('/auth/logout', { method: 'POST' }),

  me: () => ccRequest<{ admin: AdminIdentity; server: ServerDiagnostics }>('/auth/me'),

  overview: (days = 30) => ccRequest<OverviewResponse>(`/overview?days=${days}`),

  listStores: (params: { search?: string; status?: string; plan?: string; page?: number; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.status) qs.set('status', params.status);
    if (params.plan) qs.set('plan', params.plan);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    return ccRequest<{ stores: StoreSummary[]; total: number; page: number; limit: number }>(
      `/stores?${qs.toString()}`
    );
  },

  createStore: (payload: {
    name: string;
    currency?: string;
    address?: string;
    phone?: string;
    email?: string;
    plan?: string;
    notes?: string;
    owner?: { name?: string; email?: string; password?: string; pin?: string };
  }) => ccRequest<{ store: StoreSummary; owner: any }>('/stores', { method: 'POST', body: JSON.stringify(payload) }),

  getStore: (id: number) => ccRequest<StoreDetailResponse>(`/stores/${id}`),

  getStoreData: <T = any>(
    id: number,
    section: StoreDataSection,
    params: { search?: string; page?: number; limit?: number } = {}
  ) => {
    const qs = new URLSearchParams({ section });
    if (params.search) qs.set('search', params.search);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    return ccRequest<{ section: StoreDataSection; items: T[]; devices?: FleetDevice[]; clients?: ClientSession[]; total: number; page: number; limit: number }>(
      `/stores/${id}/data?${qs.toString()}`
    );
  },

  updateStore: (
    id: number,
    payload: Partial<{
      status: 'active' | 'suspended';
      suspended_reason: string | null;
      plan: string;
      notes: string | null;
      name: string;
      currency: string;
      allow_open_seller_entry: boolean;
      loyalty_enabled: boolean;
    }>
  ) => ccRequest<{ store: StoreSummary }>(`/stores/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  exportStoreJson: async (id: number) => {
    const base = getDefaultHubUrl().replace(/\/+$/, '');
    const token = getStoredToken();
    const res = await fetch(`${base}/api/command-center/stores/${id}/export`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new CommandCenterApiError('Export failed', res.status);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `magida-store-${id}-export.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  listUsers: (
    params: { search?: string; role?: string; store_id?: number | ''; active?: string; include_presets?: boolean; page?: number; limit?: number } = {}
  ) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.role) qs.set('role', params.role);
    if (params.store_id) qs.set('store_id', String(params.store_id));
    if (params.active) qs.set('active', params.active);
    if (params.include_presets) qs.set('include_presets', 'true');
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    return ccRequest<{ users: GlobalUser[]; total: number; page: number; limit: number }>(`/users?${qs.toString()}`);
  },

  updateUser: (
    id: number,
    payload: Partial<{
      active: boolean;
      role: 'admin' | 'manager' | 'seller';
      max_discount_percent: number;
      name: string;
      unlock_pin: boolean;
    }>
  ) => ccRequest<{ user: any }>(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  forceLogoutUser: (id: number) => ccRequest<{ ok: boolean }>(`/users/${id}/force-logout`, { method: 'POST' }),

  resetUserCredentials: (id: number, payload: { password?: string; pin?: string | null }) =>
    ccRequest<{ ok: boolean }>(`/users/${id}/reset-credentials`, { method: 'POST', body: JSON.stringify(payload) }),

  listClients: (
    params: { platform?: string; status?: string; store_id?: number | ''; search?: string; blocked?: string } = {}
  ) => {
    const qs = new URLSearchParams();
    if (params.platform) qs.set('platform', params.platform);
    if (params.status) qs.set('status', params.status);
    if (params.store_id) qs.set('store_id', String(params.store_id));
    if (params.search) qs.set('search', params.search);
    if (params.blocked) qs.set('blocked', params.blocked);
    return ccRequest<{ clients: ClientSession[]; devices: FleetDevice[]; as_of: string }>(`/clients?${qs.toString()}`);
  },

  setClientBlock: (installId: string, blocked: boolean, blocked_reason?: string) =>
    ccRequest<{ client: ClientSession }>(`/clients/${encodeURIComponent(installId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ blocked, blocked_reason }),
    }),

  deleteClient: (installId: string) =>
    ccRequest<{ ok: boolean }>(`/clients/${encodeURIComponent(installId)}`, { method: 'DELETE' }),

  updateDevice: (id: number, payload: { status?: 'active' | 'revoked'; device_name?: string }) =>
    ccRequest<{ device: FleetDevice }>(`/devices/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  getConfig: () =>
    ccRequest<{
      remote_config: RemoteConfigData;
      app_control: AppControlData;
      updated_at: string | null;
      updated_by: string | null;
    }>('/config'),

  updateConfig: (payload: { remote_config?: Partial<RemoteConfigData>; app_control?: Partial<AppControlData> }) =>
    ccRequest<{
      ok: boolean;
      remote_config: RemoteConfigData;
      app_control: AppControlData;
      updated_at: string;
      updated_by: string;
    }>('/config', { method: 'PUT', body: JSON.stringify(payload) }),

  listBroadcasts: () => ccRequest<{ broadcasts: BroadcastItem[] }>('/broadcasts'),

  createBroadcast: (payload: {
    title: string;
    message: string;
    badge?: string;
    type?: 'banner' | 'modal' | 'ticker';
    target_platform?: 'all' | 'web' | 'mobile';
    target_store_id?: number | null;
    cta_label?: string | null;
    cta_url?: string | null;
    is_active?: boolean;
    expires_at?: string;
  }) => ccRequest<{ broadcast: BroadcastItem }>('/broadcasts', { method: 'POST', body: JSON.stringify(payload) }),

  updateBroadcast: (
    id: number,
    payload: Partial<{ is_active: boolean; title: string; message: string; badge: string; target_platform: string }>
  ) => ccRequest<{ broadcast: BroadcastItem }>(`/broadcasts/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  deleteBroadcast: (id: number) => ccRequest<{ ok: boolean }>(`/broadcasts/${id}`, { method: 'DELETE' }),

  getErrors: (params: { days?: number; store_id?: number | ''; platform?: string; search?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.days) qs.set('days', String(params.days));
    if (params.store_id) qs.set('store_id', String(params.store_id));
    if (params.platform) qs.set('platform', params.platform);
    if (params.search) qs.set('search', params.search);
    return ccRequest<ErrorsResponse>(`/errors?${qs.toString()}`);
  },

  getDownloads: (days = 30) => ccRequest<DownloadsResponse>(`/downloads?days=${days}`),

  getAuditLogs: (params: { scope?: string; store_id?: number | ''; search?: string; page?: number; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.scope) qs.set('scope', params.scope);
    if (params.store_id) qs.set('store_id', String(params.store_id));
    if (params.search) qs.set('search', params.search);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    return ccRequest<{ logs: AuditLogEntry[]; total: number; page: number; limit: number }>(
      `/audit-logs?${qs.toString()}`
    );
  },
};
