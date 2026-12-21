import { getDeviceId, setMeta, getMeta, setJsonMeta, getJsonMeta } from '../db/dexie';
import { setServerUrl, normalizeServerUrl, getApiBase, getSavedServerUrl } from './serverUrl';

const DEVICE_TOKEN_KEY = 'magida_device_token';
const DEVICE_NAME_KEY = 'magida_device_name';
const PAIRED_STORE_KEY = 'magida_paired_store';

export interface PairedStoreInfo {
  id: number;
  name: string;
  currency: string;
  address?: string | null;
  phone?: string | null;
  receipt_footer?: string | null;
  momo_number?: string | null;
  om_number?: string | null;
  logo_url?: string | null;
}

export function getDeviceToken(): string | null {
  try {
    return localStorage.getItem(DEVICE_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setDeviceToken(token: string | null) {
  try {
    if (token) localStorage.setItem(DEVICE_TOKEN_KEY, token);
    else localStorage.removeItem(DEVICE_TOKEN_KEY);
  } catch {}
}

export function getPairedStore(): PairedStoreInfo | null {
  try {
    const raw = localStorage.getItem(PAIRED_STORE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setPairedStore(store: PairedStoreInfo | null) {
  try {
    if (store) localStorage.setItem(PAIRED_STORE_KEY, JSON.stringify(store));
    else localStorage.removeItem(PAIRED_STORE_KEY);
  } catch {}
}

export function isDevicePaired(): boolean {
  return Boolean(getDeviceToken() && getPairedStore());
}

export function getDeviceName(): string {
  try {
    const name = localStorage.getItem(DEVICE_NAME_KEY);
    if (name) return name;
  } catch {}

  const ua = navigator.userAgent;
  if (/iPad|Tablet/i.test(ua)) return 'Store Tablet';
  if (/Android|iPhone/i.test(ua)) return 'Cashier Phone';
  return 'POS Terminal';
}

export function setDeviceName(name: string) {
  try {
    localStorage.setItem(DEVICE_NAME_KEY, name.trim());
  } catch {}
}

export function getDeviceType(): 'pos' | 'tablet' | 'phone' | 'desktop' {
  const ua = navigator.userAgent;
  if (/iPad|Tablet/i.test(ua)) return 'tablet';
  if (/Android|iPhone/i.test(ua)) return 'phone';
  return 'pos';
}

import { discoverLocalHubs, probeHub } from './discovery';

export interface PairingPayload {
  hub_url?: string;
  hub_urls?: string[];
  pairing_code?: string;
  token?: string;
  device_name?: string;
}

/** Why pairing failed. The UI turns this into a translated message. */
export type PairingErrorCode =
  | 'hub-not-found'
  | 'timeout'
  | 'unreachable'
  | 'bad-response'
  | 'invalid-code'
  | 'rate-limited'
  | 'rejected'
  | 'failed';

export interface PairingResult {
  ok: boolean;
  store?: PairedStoreInfo;
  /** Set when ok is false. */
  code?: PairingErrorCode;
  /** English detail for logs; never shown as-is. */
  error?: string;
  /** The API address that was tried, for messages that name it. */
  address?: string;
}

function rejectionCode(status: number): PairingErrorCode {
  if (status === 429) return 'rate-limited';
  if (status === 400 || status === 401 || status === 404 || status === 410) return 'invalid-code';
  return 'rejected';
}

/**
 * Complete the device pairing handshake.
 * Takes either a scanned QR payload or manual 6-digit code.
 *
 * The hub address is saved only once the hub accepts this device, so a wrong,
 * expired or unreachable code never replaces a server address that works.
 */
export async function completePairing(payload: PairingPayload): Promise<PairingResult> {
  let apiBase = getApiBase();
  try {
    const candidateUrls: string[] = [];
    if (payload.hub_urls && Array.isArray(payload.hub_urls)) {
      candidateUrls.push(...payload.hub_urls);
    }
    if (payload.hub_url) {
      candidateUrls.push(payload.hub_url);
    }

    if (candidateUrls.length > 0) {
      // Race candidate URLs to find the fastest responding one; if every probe
      // times out, still try the first valid address directly.
      const probeResults = await Promise.all(candidateUrls.map((u) => probeHub(u, 1500)));
      const healthyHub = probeResults.find((r) => r !== null);
      const chosen = healthyHub?.url ?? candidateUrls.map((u) => normalizeServerUrl(u)).find(Boolean);
      if (chosen) apiBase = chosen;
    } else if (!getSavedServerUrl() || getApiBase() === '/api') {
      // Auto-discover local Store Hub if no URL was explicitly provided
      try {
        const hubs = await discoverLocalHubs();
        if (hubs.length > 0) apiBase = hubs[0].url;
      } catch {}
    }

    if (apiBase === '/api' && typeof window !== 'undefined' && (window as any).Capacitor?.isNativePlatform?.()) {
      return {
        ok: false,
        code: 'hub-not-found',
        error: 'Store Hub not found on the local network and no address was given.',
      };
    }

    const deviceId = await getDeviceId();
    const deviceName = payload.device_name || getDeviceName();
    const deviceType = getDeviceType();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    let res: Response;
    try {
      res = await fetch(`${apiBase}/devices/pairing/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          pairing_code: payload.pairing_code,
          token: payload.token,
          device_id: deviceId,
          device_name: deviceName,
          device_type: deviceType,
        }),
      });
    } catch (fetchErr: any) {
      if (fetchErr?.name === 'AbortError') {
        return { ok: false, code: 'timeout', error: 'Pairing request timed out.', address: apiBase };
      }
      return {
        ok: false,
        code: 'unreachable',
        error: `Could not reach ${apiBase}: ${fetchErr?.message ?? fetchErr}`,
        address: apiBase,
      };
    } finally {
      clearTimeout(timer);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        code: 'bad-response',
        error: `Non-JSON response (${res.status}) from ${apiBase}.`,
        address: apiBase,
      };
    }

    let data: any;
    try {
      data = await res.json();
    } catch {
      return { ok: false, code: 'bad-response', error: 'Malformed JSON response.', address: apiBase };
    }

    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        code: rejectionCode(res.status),
        error: data?.error || `Pairing rejected (${res.status}).`,
        address: apiBase,
      };
    }

    if (apiBase !== getApiBase()) setServerUrl(apiBase);
    setDeviceToken(data.device_token);
    if (data.store) {
      setPairedStore(data.store);
      await setJsonMeta('store_profile', data.store);
    }

    return { ok: true, store: data.store };
  } catch (err: any) {
    return { ok: false, code: 'failed', error: err?.message || 'Pairing failed.', address: apiBase };
  }
}

export async function unpairDevice() {
  setDeviceToken(null);
  setPairedStore(null);
  setServerUrl(null);
}
