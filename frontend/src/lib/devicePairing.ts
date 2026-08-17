import { getDeviceId, setMeta, getMeta, setJsonMeta, getJsonMeta } from '../db/dexie';
import { setServerUrl, normalizeServerUrl, getApiBase } from './serverUrl';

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

export interface PairingPayload {
  hub_url?: string;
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
    let hubUrl = payload.hub_url;
    if (hubUrl) {
      const normalized = normalizeServerUrl(hubUrl);
      if (normalized) {
        setServerUrl(normalized);
      }
    }

    const apiBase = getApiBase();
    const deviceId = await getDeviceId();
    const deviceName = payload.device_name || getDeviceName();
    const deviceType = getDeviceType();

    const res = await fetch(`${apiBase}/devices/pairing/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairing_code: payload.pairing_code,
        token: payload.token,
        device_id: deviceId,
        device_name: deviceName,
        device_type: deviceType,
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'Pairing failed. Please check the code.' };
    }

    setDeviceToken(data.device_token);
    if (data.store) {
      setPairedStore(data.store);
      await setJsonMeta('store_profile', data.store);
    }

    return { ok: true, store: data.store };
  } catch (err: any) {
    return { ok: false, error: err.message || 'Could not reach the Store Hub.' };
  }
}

export async function unpairDevice() {
  setDeviceToken(null);
  setPairedStore(null);
  setServerUrl(null);
}
