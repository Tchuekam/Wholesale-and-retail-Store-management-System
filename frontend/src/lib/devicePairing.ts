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

/**
 * Complete the device pairing handshake.
 * Takes either a scanned QR payload or manual 6-digit code.
 */
export async function completePairing(
  payload: PairingPayload
): Promise<{ ok: boolean; error?: string; store?: PairedStoreInfo }> {
  try {
    const candidateUrls: string[] = [];
    if (payload.hub_urls && Array.isArray(payload.hub_urls)) {
      candidateUrls.push(...payload.hub_urls);
    }
    if (payload.hub_url) {
      candidateUrls.push(payload.hub_url);
    }

    if (candidateUrls.length > 0) {
      // Race candidate URLs to find the fastest responding one
      const probeResults = await Promise.all(candidateUrls.map((u) => probeHub(u, 1500)));
      const healthyHub = probeResults.find((r) => r !== null);
      if (healthyHub) {
        setServerUrl(healthyHub.url);
      } else {
        // If probes timed out, try the first normalized URL directly
        const normalized = normalizeServerUrl(candidateUrls[0]);
        if (normalized) setServerUrl(normalized);
      }
    } else if (!getSavedServerUrl() || getApiBase() === '/api') {
      // Auto-discover local Store Hub if no URL was explicitly provided
      try {
        const hubs = await discoverLocalHubs();
        if (hubs.length > 0) {
          setServerUrl(hubs[0].url);
        }
      } catch {}
    }

    const apiBase = getApiBase();
    if (apiBase === '/api' && typeof window !== 'undefined' && (window as any).Capacitor?.isNativePlatform?.()) {
      return {
        ok: false,
        error: 'Store Hub not found on local network. Please scan the QR code from the store computer screen or enter the Hub IP address.',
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
      if (fetchErr.name === 'AbortError') {
        return { ok: false, error: 'Connection timed out. Please check that the Store Hub computer is running.' };
      }
      return { ok: false, error: `Could not reach Store Hub at ${apiBase}. (${fetchErr.message})` };
    } finally {
      clearTimeout(timer);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        error: `Invalid response from server (${res.status}). Ensure the Store Hub is running on this address.`,
      };
    }

    let data: any;
    try {
      data = await res.json();
    } catch {
      return { ok: false, error: 'Server returned a malformed response.' };
    }

    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'Pairing was rejected. Please check the code.' };
    }

    setDeviceToken(data.device_token);
    if (data.store) {
      setPairedStore(data.store);
      await setJsonMeta('store_profile', data.store);
    }

    return { ok: true, store: data.store };
  } catch (err: any) {
    return { ok: false, error: err.message || 'Could not complete pairing with Store Hub.' };
  }
}

export async function unpairDevice() {
  setDeviceToken(null);
  setPairedStore(null);
  setServerUrl(null);
}
