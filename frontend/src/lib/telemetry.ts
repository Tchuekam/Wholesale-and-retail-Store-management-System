import { db, getMeta, setMeta } from '../db/dexie';

const POSTHOG_API_KEY = 'phc_oknm4hV8NtVZRMxEZJNfBEEzzbyce9kcr9Ku87YszRBu';
const POSTHOG_HOST = 'https://us.i.posthog.com';

const INSTALL_ID_KEY = 'magida_install_id';
const FIRST_SEEN_KEY = 'magida_first_installed_at';

let cachedInstallId: string | null = null;

export function getInstallId(): string {
  if (cachedInstallId) return cachedInstallId;
  let id = localStorage.getItem(INSTALL_ID_KEY);
  if (!id) {
    id = 'inst_' + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2, 15) + Date.now().toString(36));
    localStorage.setItem(INSTALL_ID_KEY, id);
    localStorage.setItem(FIRST_SEEN_KEY, new Date().toISOString());
  }
  cachedInstallId = id;
  return id;
}

export function getDeviceMetadata() {
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const isCapacitor = typeof (window as any).Capacitor !== 'undefined';

  return {
    distinct_id: getInstallId(),
    app_version: (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0'),
    platform: isCapacitor ? 'android_native' : isMobile ? 'mobile_web' : 'desktop_web',
    user_agent: navigator.userAgent,
    language: navigator.language,
    screen_width: window.screen?.width || 0,
    screen_height: window.screen?.height || 0,
    online: navigator.onLine,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Capture an analytics event.
 * If online, sends immediately to PostHog.
 * If offline or request fails, queues locally in Dexie for reliable sync.
 */
export async function trackEvent(eventName: string, customProps: Record<string, any> = {}) {
  const eventId = 'evt_' + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2, 10) + Date.now().toString(36));
  const payload = {
    ...getDeviceMetadata(),
    ...customProps,
  };

  if (!navigator.onLine) {
    await queueEventLocally(eventId, eventName, payload);
    return;
  }

  try {
    const res = await fetch(`${POSTHOG_HOST}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_API_KEY,
        event: eventName,
        properties: payload,
        timestamp: new Date().toISOString(),
      }),
    });

    if (!res.ok) {
      await queueEventLocally(eventId, eventName, payload);
    }
  } catch {
    await queueEventLocally(eventId, eventName, payload);
  }
}

async function queueEventLocally(id: string, event: string, properties: Record<string, any>) {
  try {
    await db.telemetryEvents.put({
      id,
      event,
      properties,
      created_at: new Date().toISOString(),
      status: 'pending',
      attempts: 0,
    });
  } catch (err) {
    console.warn('Failed to queue offline telemetry event:', err);
  }
}

/**
 * Flushes buffered offline telemetry events to PostHog in batches.
 * Called automatically on reconnection and during sales sync cycles.
 */
export async function flushTelemetryQueue(): Promise<number> {
  if (!navigator.onLine) return 0;

  try {
    const pending = await db.telemetryEvents
      .where({ status: 'pending' })
      .limit(30)
      .toArray();

    if (pending.length === 0) return 0;

    const batch = pending.map((item) => ({
      event: item.event,
      properties: {
        ...item.properties,
        flushed_from_offline_queue: true,
        original_created_at: item.created_at,
      },
      timestamp: item.created_at,
    }));

    const res = await fetch(`${POSTHOG_HOST}/batch/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_API_KEY,
        batch,
      }),
    });

    if (res.ok) {
      const ids = pending.map((p) => p.id);
      await db.telemetryEvents.bulkDelete(ids);
      return pending.length;
    }
  } catch (err) {
    console.warn('Error flushing telemetry queue:', err);
  }

  return 0;
}

/**
 * Initialize telemetry on app start.
 */
export async function initTelemetry() {
  const installId = getInstallId();
  const alreadyTracked = await getMeta('telemetry_install_tracked');

  if (!alreadyTracked) {
    await trackEvent('app_installed', {
      first_installed_at: localStorage.getItem(FIRST_SEEN_KEY) || new Date().toISOString(),
    });
    await setMeta('telemetry_install_tracked', 'true');
  }

  await trackEvent('session_start', {
    referrer: document.referrer || 'direct',
  });

  // Flush any pending offline events on reconnection
  window.addEventListener('online', () => {
    flushTelemetryQueue();
  });

  // Background flush every 5 minutes
  setInterval(() => {
    flushTelemetryQueue();
  }, 5 * 60 * 1000);
}
