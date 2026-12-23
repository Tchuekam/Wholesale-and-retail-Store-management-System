import { isServerReachable } from './api';
import { autoHealConnection } from './discovery';

export type ConnectionState =
  | 'DISCOVERING'
  | 'CONNECTING'
  | 'ONLINE'
  | 'LOCAL_HUB_OFFLINE'
  | 'OFFLINE'
  | 'RECONNECTING'
  | 'SYNCING';

export interface ConnectionInfo {
  state: ConnectionState;
  isOnline: boolean;
  hubReachable: boolean;
  lastConnectedAt: string | null;
  retryAttempt: number;
}

let currentState: ConnectionInfo = {
  state: 'CONNECTING',
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : false,
  hubReachable: false,
  lastConnectedAt: null,
  retryAttempt: 0,
};

type StateListener = (info: ConnectionInfo) => void;
const listeners = new Set<StateListener>();

function emit() {
  for (const listener of listeners) {
    listener(currentState);
  }
}

export function setConnectionState(partial: Partial<ConnectionInfo>) {
  currentState = { ...currentState, ...partial };
  emit();
}

export function getConnectionInfo(): ConnectionInfo {
  return currentState;
}

export function subscribeConnectionState(listener: StateListener): () => void {
  listeners.add(listener);
  listener(currentState);
  return () => {
    listeners.delete(listener);
  };
}

let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let lastAutoHealAttempt = 0;
let autoHealFailures = 0;
const AUTO_HEAL_COOLDOWNS_MS = [45_000, 120_000, 300_000, 900_000];

export async function checkConnection(): Promise<boolean> {
  const reachable = await isServerReachable();
  if (reachable) {
    autoHealFailures = 0;
    setConnectionState({
      state: 'ONLINE',
      hubReachable: true,
      isOnline: true,
      lastConnectedAt: new Date().toISOString(),
      retryAttempt: 0,
    });
    return true;
  }

  const isDeviceOnline = typeof navigator !== 'undefined' ? navigator.onLine : false;

  // Not reachable — try quick auto-healing discovery in case DHCP changed IP
  // Only when network interface is up, with escalating backoff (45s -> 2m -> 5m -> 15m).
  const now = Date.now();
  const cooldownMs = AUTO_HEAL_COOLDOWNS_MS[Math.min(autoHealFailures, AUTO_HEAL_COOLDOWNS_MS.length - 1)];
  if (isDeviceOnline && now - lastAutoHealAttempt > cooldownMs) {
    lastAutoHealAttempt = now;
    setConnectionState({ state: 'DISCOVERING' });
    const healed = await autoHealConnection({ quickOnly: true });
    if (healed) {
      const verified = await isServerReachable();
      if (verified) {
        autoHealFailures = 0;
        setConnectionState({
          state: 'ONLINE',
          hubReachable: true,
          isOnline: true,
          lastConnectedAt: new Date().toISOString(),
          retryAttempt: 0,
        });
        return true;
      }
    }
    autoHealFailures += 1;
  }

  setConnectionState({
    state: isDeviceOnline ? 'LOCAL_HUB_OFFLINE' : 'OFFLINE',
    hubReachable: false,
    isOnline: isDeviceOnline,
  });
  scheduleReconnect();
  return false;
}

function scheduleReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);

  const attempt = currentState.retryAttempt + 1;
  // Exponential backoff with jitter: 1.5s, 3s, 6s, 12s, max 30s
  const baseDelay = Math.min(30000, 1500 * Math.pow(1.8, Math.min(attempt, 6)));
  const jitter = Math.random() * 800;
  const delay = Math.round(baseDelay + jitter);

  // Preserve OFFLINE / LOCAL_HUB_OFFLINE during backoff wait; only show
  // RECONNECTING while the active probe executes.
  setConnectionState({ retryAttempt: attempt });

  reconnectTimer = setTimeout(async () => {
    setConnectionState({ state: 'RECONNECTING' });
    await checkConnection();
  }, delay);
}

export function startConnectionMonitoring() {
  if (typeof window === 'undefined') return;

  const handleOnline = () => {
    setConnectionState({ isOnline: true });
    checkConnection();
  };

  const handleOffline = () => {
    // Browser reports no internet, but a LAN-only Store Hub may still be reachable.
    setConnectionState({ isOnline: false });
    checkConnection();
  };

  const handleVisibility = () => {
    if (document.visibilityState === 'visible') {
      checkConnection();
    }
  };

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  document.addEventListener('visibilitychange', handleVisibility);

  // Initial check
  checkConnection();

  // Periodic heartbeat every 45s
  const heartbeat = setInterval(checkConnection, 45000);

  return () => {
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    document.removeEventListener('visibilitychange', handleVisibility);
    clearInterval(heartbeat);
    if (reconnectTimer) clearTimeout(reconnectTimer);
  };
}
