import { getApiBase, getSavedServerUrl, setServerUrl, normalizeServerUrl, isNativeApp } from './serverUrl';
import { getPairedStore } from './devicePairing';

export interface DiscoveredHub {
  store_id: number;
  store_name: string;
  url: string;
  version?: string;
  setup_completed?: boolean;
  latency_ms: number;
}

let isScanning = false;

/** Probe a single candidate URL for Magida Hub presence. */
export async function probeHub(rawUrl: string, timeoutMs = 1200): Promise<DiscoveredHub | null> {
  const base = normalizeServerUrl(rawUrl);
  if (!base) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();

  try {
    const res = await fetch(`${base}/discovery/info`, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
    const latency = Math.round(performance.now() - start);

    if (res.ok) {
      const ct = res.headers.get('content-type') || '';
      if (/\bapplication\/json\b/i.test(ct)) {
        const data = await res.json().catch(() => null);
        if (data?.type === 'magida_hub') {
          return {
            store_id: data.store_id,
            store_name: data.store_name || 'Magida Store',
            url: base,
            version: data.version,
            setup_completed: data.setup_completed,
            latency_ms: latency,
          };
        }
      }
    }
  } catch {
    // Fallback: check /health with a fresh AbortController (primary may have timed out)
    const fallbackController = new AbortController();
    const fallbackTimer = setTimeout(() => fallbackController.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}/health`, {
        method: 'GET',
        signal: fallbackController.signal,
        cache: 'no-store',
      });
      if (res.ok) {
        const ct = res.headers.get('content-type') || '';
        if (/\bapplication\/json\b/i.test(ct)) {
          const data = await res.json().catch(() => null);
          if (data && data.ok === true) {
            const latency = Math.round(performance.now() - start);
            return {
              store_id: 1,
              store_name: 'Magida Store',
              url: base,
              version: data.version,
              latency_ms: latency,
            };
          }
        }
      }
    } catch {
      return null;
    } finally {
      clearTimeout(fallbackTimer);
    }
  } finally {
    clearTimeout(timer);
  }
  return null;
}

/**
 * Scan candidate IP addresses on the local subnet to locate Magida Hubs.
 * When `quickOnly` is true (background auto-heal), probes priority candidates
 * and common gateway/host IPs on the saved subnet only instead of sweeping 11 subnets.
 */
export async function discoverLocalHubs(opts?: { quickOnly?: boolean }): Promise<DiscoveredHub[]> {
  if (isScanning) return [];
  isScanning = true;
  const quickOnly = Boolean(opts?.quickOnly);

  const candidates: string[] = [];
  const current = getSavedServerUrl();
  const isHttpsBrowser =
    typeof window !== 'undefined' && window.location?.protocol === 'https:' && !isNativeApp();

  if (current && (!isHttpsBrowser || current.startsWith('https://'))) {
    candidates.push(current);
  }

  if (typeof window !== 'undefined' && window.location?.origin) {
    candidates.push(window.location.origin);
  }
  if (!isHttpsBrowser) {
    candidates.push('http://localhost:4000');
    candidates.push('http://127.0.0.1:4000');
  }

  // If we have a past IP, sweep that subnet first
  const knownSubnets = new Set<string>();
  const savedSubnetMatch = current?.match(/https?:\/\/(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}/);
  if (savedSubnetMatch) knownSubnets.add(savedSubnetMatch[1]);

  if (!quickOnly || knownSubnets.size === 0) {
    // Standard local hotspot, Wi-Fi, and fiber router subnets
    knownSubnets.add('192.168.1');   // Common router default
    knownSubnets.add('192.168.0');   // Common router default
    if (!quickOnly) {
      knownSubnets.add('192.168.8');   // Huawei / ZTE 4G routers & mobile modems
      knownSubnets.add('192.168.100'); // Orange / MTN / Fiber ONTs
      knownSubnets.add('192.168.137'); // Windows Mobile Hotspot
      knownSubnets.add('192.168.43');  // Android Hotspot
      knownSubnets.add('172.20.10');   // iOS Hotspot
      knownSubnets.add('192.168.2');
      knownSubnets.add('192.168.4');
      knownSubnets.add('10.0.0');
      knownSubnets.add('10.0.1');
    }
  }

  const foundMap = new Map<string, DiscoveredHub>();

  try {
    // 1. Check priority candidates first
    const priorityResults = await Promise.all(candidates.map((c) => probeHub(c, 1000)));
    for (const res of priorityResults) {
      if (res && !foundMap.has(res.url)) {
        foundMap.set(res.url, res);
      }
    }

    // If already found on current/local, or running on an HTTPS web origin where
    // raw http://192.168.x.x requests are blocked as Mixed Content, stop cleanly.
    if (foundMap.size > 0 || isHttpsBrowser) {
      return Array.from(foundMap.values());
    }

    // 2. Fast check common gateway/server host numbers across target subnets (.1, .50, .100, .101, .150, .200)
    const commonHostIps: string[] = [];
    for (const subnet of knownSubnets) {
      for (const hostNum of [1, 2, 50, 100, 101, 105, 110, 150, 200, 254]) {
        commonHostIps.push(`http://${subnet}.${hostNum}:4000`);
      }
    }
    const fastResults = await Promise.all(commonHostIps.map((u) => probeHub(u, 750)));
    for (const res of fastResults) {
      if (res && !foundMap.has(res.url)) {
        foundMap.set(res.url, res);
      }
    }
    if (foundMap.size > 0 || quickOnly) {
      return Array.from(foundMap.values());
    }

    // 3. Parallel sweep across likely subnets in batches (manual discovery only)
    for (const subnet of knownSubnets) {
      const batchSize = 25;
      for (let start = 1; start <= 254; start += batchSize) {
        const urls: string[] = [];
        for (let i = start; i < start + batchSize && i <= 254; i++) {
          urls.push(`http://${subnet}.${i}:4000`);
        }

        const results = await Promise.all(urls.map((u) => probeHub(u, 600)));
        for (const res of results) {
          if (res && !foundMap.has(res.url)) {
            foundMap.set(res.url, res);
          }
        }

        // If we found a store, stop sweeping
        if (foundMap.size > 0) break;
      }
      if (foundMap.size > 0) break;
    }

    return Array.from(foundMap.values());
  } finally {
    isScanning = false;
  }
}

/**
 * Automatically recover from DHCP / IP changes.
 * Scans the local network, finds the paired store's hub, and updates the address.
 * Never silently switches a paired device to a different store's hub.
 */
export async function autoHealConnection(opts?: { quickOnly?: boolean }): Promise<boolean> {
  const paired = getPairedStore();
  const hubs = await discoverLocalHubs(opts);

  if (hubs.length === 0) return false;

  // Paired devices must ONLY auto-heal to a hub matching their paired store_id
  const match = paired ? hubs.find((h) => Number(h.store_id) === Number(paired.id)) : hubs[0];
  if (match) {
    setServerUrl(match.url);
    console.log(`[AutoHeal] Seamlessly reconnected to Magida Hub at ${match.url}`);
    return true;
  }
  return false;
}
