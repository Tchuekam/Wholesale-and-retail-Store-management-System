/**
 * Live sync: keeps every device of a store, web tab and Android app alike,
 * showing the same thing within about a second of a change anywhere.
 *
 * The hub holds a Server-Sent Events stream open (`GET /api/live/events`) and
 * writes one line to it after every successful write: which topics changed,
 * never the data. On each line this device:
 *   1. runs a sync cycle, which pushes anything it has queued and pulls the
 *      catalog into Dexie, so the till (which reads Dexie live) updates; and
 *   2. tells open screens whose topics match to refetch (`useLiveRefresh`).
 *
 * The stream is read with fetch rather than EventSource, because EventSource
 * cannot send the Authorization header and a token in the URL would end up in
 * proxy logs.
 *
 * Nothing here replaces the 30-second sync timer in sync.ts. If the stream is
 * down (older hub, proxy that buffers, phone asleep) devices fall back to it,
 * so a missed event costs speed, never data.
 */
import { useEffect, useRef } from 'react';
import { buildIdentityHeaders, hasRealAuthToken } from './api';
import { getApiBase } from './serverUrl';
import { getDeviceToken } from './devicePairing';
import { registerOutboxChangeListener } from './offlineData';
import { isSyncInFlight, runSync } from './sync';

export type LiveTopic =
  | 'catalog'
  | 'inventory'
  | 'sales'
  | 'customers'
  | 'dues'
  | 'expenses'
  | 'proformas'
  | 'purchasing'
  | 'staff'
  | 'store'
  | 'devices'
  | 'all';

export interface LiveChange {
  topics: LiveTopic[];
  /** Install id of the device that made the change, when the hub knows it. */
  origin: string | null;
  at: string;
}

export interface LiveStatus {
  /** The stream is open and the hub has confirmed it. */
  connected: boolean;
  /** When the last change from the hub arrived. */
  lastEventAt: string | null;
}

/** Changes arriving together (a sale moves stock, customers and dues) refresh once. */
const CHANGE_DEBOUNCE_MS = 300;
/** A local edit queued while online is pushed this soon, not at the next timer tick. */
const OUTBOX_PUSH_DELAY_MS = 1_200;
/** The hub pings every 25 s; nothing for this long means the stream is dead. */
const STALL_TIMEOUT_MS = 70_000;
/** A phone screen that stays off this long closes the stream to save battery. */
const HIDDEN_DISCONNECT_MS = 60_000;
const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;
/** An older hub without the feed answers 404; ask again much later. */
const UNSUPPORTED_RETRY_MS = 10 * 60_000;

let started = false;
let controller: AbortController | null = null;
/** Streams this module closed on purpose, which must not schedule a reconnect. */
const closedOnPurpose = new WeakSet<AbortController>();
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
let stallTimer: ReturnType<typeof setTimeout> | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let outboxTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribeOutbox: (() => void) | null = null;
let backoffMs = MIN_BACKOFF_MS;
let everConnected = false;
let pendingTopics = new Set<LiveTopic>();
let pendingOrigin: string | null = null;

let status: LiveStatus = { connected: false, lastEventAt: null };
const statusListeners = new Set<(s: LiveStatus) => void>();
const changeListeners = new Set<(c: LiveChange) => void>();

function setStatus(partial: Partial<LiveStatus>) {
  const next = { ...status, ...partial };
  if (next.connected === status.connected && next.lastEventAt === status.lastEventAt) return;
  status = next;
  for (const l of statusListeners) {
    try {
      l(status);
    } catch {}
  }
}

export function getLiveStatus(): LiveStatus {
  return status;
}

export function subscribeLiveStatus(listener: (s: LiveStatus) => void): () => void {
  statusListeners.add(listener);
  listener(status);
  return () => statusListeners.delete(listener);
}

/** Called for every (debounced) change the hub reports. */
export function onLiveChange(listener: (c: LiveChange) => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

export function topicsMatch(wanted: readonly LiveTopic[], got: readonly LiveTopic[]): boolean {
  if (got.includes('all') || wanted.includes('all')) return true;
  return wanted.some((t) => got.includes(t));
}

/**
 * Run a sync cycle now. If one is already running it may have pulled before
 * this change landed, so run one more after it.
 */
let syncChain: Promise<void> | null = null;
let syncAgain = false;
function requestSync(): void {
  if (syncChain) {
    syncAgain = true;
    return;
  }
  syncChain = (async () => {
    try {
      do {
        const wasBusy = isSyncInFlight();
        syncAgain = false;
        await runSync();
        if (wasBusy) await runSync();
      } while (syncAgain);
    } catch {
      // runSync reports its own errors through the sync status.
    } finally {
      syncChain = null;
    }
  })();
}

function flushChange() {
  debounceTimer = null;
  const change: LiveChange = {
    topics: Array.from(pendingTopics),
    origin: pendingOrigin,
    at: new Date().toISOString(),
  };
  pendingTopics = new Set();
  pendingOrigin = null;
  if (change.topics.length === 0) return;

  requestSync();
  for (const l of changeListeners) {
    try {
      l(change);
    } catch {}
  }
  try {
    window.dispatchEvent(new CustomEvent('magida:live-change', { detail: change }));
  } catch {}
}

function queueChange(topics: LiveTopic[], origin: string | null) {
  // Several devices in one burst: none of them is "the" origin.
  pendingOrigin = pendingTopics.size === 0 ? origin : pendingOrigin === origin ? origin : null;
  for (const t of topics) pendingTopics.add(t);
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(flushChange, CHANGE_DEBOUNCE_MS);
}

function hasCredentials(): boolean {
  return hasRealAuthToken() || Boolean(getDeviceToken());
}

function clearStallTimer() {
  if (stallTimer) clearTimeout(stallTimer);
  stallTimer = null;
}

function armStallTimer() {
  clearStallTimer();
  stallTimer = setTimeout(() => {
    // Half-open sockets are common on phones that change networks.
    controller?.abort();
  }, STALL_TIMEOUT_MS);
}

function scheduleReconnect(delayMs: number) {
  if (!started) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, delayMs);
}

function nextBackoff(): number {
  const jitter = Math.random() * 0.3 * backoffMs;
  const delay = backoffMs + jitter;
  backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
  return delay;
}

function handleEvent(event: string, data: string) {
  armStallTimer();
  if (event === 'ready') {
    backoffMs = MIN_BACKOFF_MS;
    const reconnected = everConnected;
    everConnected = true;
    setStatus({ connected: true });
    // Anything that changed while the stream was down was not announced.
    if (reconnected) queueChange(['all'], null);
    return;
  }
  if (event === 'change') {
    let payload: any = null;
    try {
      payload = JSON.parse(data);
    } catch {
      return;
    }
    const topics = Array.isArray(payload?.topics)
      ? (payload.topics.filter((t: unknown) => typeof t === 'string') as LiveTopic[])
      : [];
    if (topics.length === 0) return;
    setStatus({ lastEventAt: new Date().toISOString() });
    queueChange(topics, typeof payload?.origin === 'string' ? payload.origin : null);
  }
}

/** Minimal SSE parser: `event:` and `data:` fields, blank line ends an event, `:` lines are pings. */
async function readStream(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = 'message';
  let dataLines: string[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    armStallTimer();
    buffer += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      if (line === '') {
        if (dataLines.length > 0 || eventName !== 'message') handleEvent(eventName, dataLines.join('\n'));
        eventName = 'message';
        dataLines = [];
      } else if (line.startsWith(':')) {
        // heartbeat
      } else {
        const colon = line.indexOf(':');
        const field = colon >= 0 ? line.slice(0, colon) : line;
        const value = colon >= 0 ? line.slice(colon + 1).replace(/^ /, '') : '';
        if (field === 'event') eventName = value;
        else if (field === 'data') dataLines.push(value);
      }
    }
  }
}

async function connect(): Promise<void> {
  if (!started || controller) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (!hasCredentials()) {
    scheduleReconnect(30_000);
    return;
  }

  const ctrl = new AbortController();
  controller = ctrl;
  armStallTimer();
  let retryIn: number | null = null;
  try {
    const res = await fetch(`${getApiBase()}/live/events`, {
      method: 'GET',
      headers: { ...buildIdentityHeaders(), Accept: 'text/event-stream' },
      cache: 'no-store',
      signal: ctrl.signal,
    });
    if (res.status === 404) {
      retryIn = UNSUPPORTED_RETRY_MS;
    } else if (res.status === 401 || res.status === 403) {
      // The sync cycle owns token refresh and sign-out; try again after it has run.
      retryIn = 60_000;
    } else if (!res.ok || !res.body || typeof res.body.getReader !== 'function') {
      retryIn = res.status === 503 ? 60_000 : nextBackoff();
    } else {
      await readStream(res.body);
      // The hub ends streams on purpose every 15 minutes; come straight back.
      retryIn = MIN_BACKOFF_MS;
    }
  } catch {
    retryIn = nextBackoff();
  } finally {
    if (controller === ctrl) {
      controller = null;
      clearStallTimer();
      setStatus({ connected: false });
    }
  }
  if (retryIn != null && !closedOnPurpose.has(ctrl)) scheduleReconnect(retryIn);
}

function disconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  clearStallTimer();
  const ctrl = controller;
  controller = null;
  if (ctrl) {
    closedOnPurpose.add(ctrl);
    ctrl.abort();
  }
  setStatus({ connected: false });
}

/** Close and reopen: after sign-in, a store switch or a new hub address. */
export function reconnectLiveSync() {
  if (!started) return;
  disconnect();
  backoffMs = MIN_BACKOFF_MS;
  void connect();
}

function handleVisibility() {
  if (document.visibilityState === 'visible') {
    if (hiddenTimer) clearTimeout(hiddenTimer);
    hiddenTimer = null;
    if (!controller) {
      backoffMs = MIN_BACKOFF_MS;
      void connect();
    }
  } else if (!hiddenTimer) {
    hiddenTimer = setTimeout(() => {
      hiddenTimer = null;
      if (document.visibilityState === 'hidden') disconnect();
    }, HIDDEN_DISCONNECT_MS);
  }
}

function handleOnline() {
  if (!controller) {
    backoffMs = MIN_BACKOFF_MS;
    void connect();
  }
}

/** Start the live feed. Idempotent. */
export function startLiveSync() {
  if (started || typeof window === 'undefined' || typeof fetch !== 'function') return;
  started = true;
  everConnected = false;
  document.addEventListener('visibilitychange', handleVisibility);
  // Capacitor fires these on the document when the Android app is resumed.
  document.addEventListener('resume', handleOnline);
  window.addEventListener('online', handleOnline);
  // Push a local edit as soon as it is queued, so other devices see it now.
  unsubscribeOutbox = registerOutboxChangeListener(() => {
    if (!status.connected) return;
    if (outboxTimer) clearTimeout(outboxTimer);
    outboxTimer = setTimeout(() => {
      outboxTimer = null;
      requestSync();
    }, OUTBOX_PUSH_DELAY_MS);
  });
  void connect();
}

export function stopLiveSync() {
  if (!started) return;
  started = false;
  document.removeEventListener('visibilitychange', handleVisibility);
  document.removeEventListener('resume', handleOnline);
  window.removeEventListener('online', handleOnline);
  unsubscribeOutbox?.();
  unsubscribeOutbox = null;
  for (const t of [hiddenTimer, debounceTimer, outboxTimer]) if (t) clearTimeout(t);
  hiddenTimer = debounceTimer = outboxTimer = null;
  pendingTopics = new Set();
  disconnect();
}

/**
 * Refetch a screen when another device changes what it shows.
 *
 * `refresh` should reload quietly (no full-screen skeleton), since it runs
 * while the user is looking at the screen. A change that arrives while the
 * tab or app is in the background is applied when it comes back.
 */
export function useLiveRefresh(topics: readonly LiveTopic[], refresh: () => void, enabled = true) {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const key = topics.join(',');

  useEffect(() => {
    if (!enabled) return;
    const wanted = key.split(',') as LiveTopic[];
    let stale = false;
    const run = () => {
      if (document.visibilityState === 'hidden') {
        stale = true;
        return;
      }
      stale = false;
      try {
        refreshRef.current();
      } catch {}
    };
    const off = onLiveChange((change) => {
      if (topicsMatch(wanted, change.topics)) run();
    });
    const onVisible = () => {
      if (stale && document.visibilityState === 'visible') run();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      off();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [key, enabled]);
}
