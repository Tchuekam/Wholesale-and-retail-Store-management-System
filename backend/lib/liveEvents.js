/**
 * Live change feed: tells every open device of a store, web tab or Android app,
 * that something it shows has changed, so it refreshes now instead of at its
 * next 30-second sync.
 *
 * An event carries topics and a timestamp, never data. A device that hears one
 * fetches through the normal authenticated endpoints, so the feed can never
 * show anyone a row their role could not already read.
 *
 * The bus is in-process: it reaches every device connected to this hub. Run a
 * single backend instance (the Store Hub and the Railway deploy both do); a
 * second instance would need a shared channel such as Postgres LISTEN/NOTIFY.
 * Devices still sync on their 30-second timer, so a missed event only costs
 * speed, never data.
 */

const HEARTBEAT_MS = 25_000;
/** Streams are closed after this long so the client reconnects and re-authenticates. */
const MAX_STREAM_MS = 15 * 60_000;
const MAX_STREAMS_PER_STORE = 100;
const MAX_STREAMS_TOTAL = 5_000;

/** storeId -> Set<client> */
const streamsByStore = new Map();
let totalStreams = 0;
let sequence = 0;

/**
 * Which topics a successful write under /api/<segment> touches. POSTs that
 * change nothing another device shows (logins, AI questions, image analysis,
 * telemetry) are listed in SKIP_PATHS so they do not wake every till.
 */
const TOPICS_BY_SEGMENT = {
  products: ['catalog'],
  inventory: ['catalog', 'inventory'],
  sync: ['sales', 'catalog', 'customers', 'dues'],
  reports: ['sales'],
  customers: ['customers'],
  dues: ['dues'],
  expenses: ['expenses'],
  proformas: ['proformas', 'sales', 'catalog'],
  purchasing: ['purchasing', 'catalog'],
  payments: ['dues', 'sales'],
  auth: ['staff', 'store'],
  devices: ['devices'],
  // These can write to several tables at once.
  backup: ['all'],
  agent: ['all'],
  vision: ['all'],
  setup: ['all'],
};

const SKIP_PATHS = [
  /^\/api\/auth\/(guest-session|claim-admin|login|pin-login|seller-session|logout|logout-all|refresh|google|google\/complete-signup|google\/link|password|pin|stores\/switch)\/?$/,
  /^\/api\/copilot\//,
  /^\/api\/telemetry\//,
  /^\/api\/live\//,
  /^\/api\/command-center\//,
  /^\/api\/devices\/pairing\//,
  /^\/api\/vision\/(analyze|inspect|receipt\/scan|signatures)(\/|$)/,
  /^\/api\/agent\/(chat|chat\/stream|keys|memories|providers|credentials|preferences|conversations)(\/|$)/,
  /^\/api\/payments\/(config|status|account)(\/|$)/,
  /^\/api\/backup\/auto(\/|$)/,
];

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function topicsForRequest(method, path) {
  if (!WRITE_METHODS.has(method)) return null;
  if (SKIP_PATHS.some((re) => re.test(path))) return null;
  const segment = path.split('/')[2];
  return TOPICS_BY_SEGMENT[segment] || null;
}

function writeEvent(client, event, payload) {
  try {
    client.res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  } catch {
    closeClient(client);
  }
}

function closeClient(client) {
  if (client.closed) return;
  client.closed = true;
  clearInterval(client.heartbeat);
  clearTimeout(client.expiry);
  const set = streamsByStore.get(client.storeId);
  if (set) {
    set.delete(client);
    if (set.size === 0) streamsByStore.delete(client.storeId);
  }
  totalStreams = Math.max(0, totalStreams - 1);
  try {
    client.res.end();
  } catch {}
}

/**
 * Tell every device of `storeId` that `topics` changed. `origin` is the install
 * id of the device that made the change, so it can skip its own echo.
 */
function publishStoreChange(storeId, topics, origin = null) {
  const set = streamsByStore.get(Number(storeId));
  if (!set || set.size === 0) return 0;
  const payload = {
    seq: ++sequence,
    topics: Array.from(new Set(topics)),
    origin: origin || null,
    at: new Date().toISOString(),
  };
  for (const client of Array.from(set)) writeEvent(client, 'change', payload);
  return set.size;
}

/**
 * Express middleware: after any successful write by a signed-in store user,
 * publish the topics it touched. Mounted once, so no route can forget to.
 */
function publishWritesMiddleware(req, res, next) {
  const topics = topicsForRequest(req.method, req.path);
  if (!topics) return next();
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    const storeId = req.user?.store_id;
    if (!storeId) return;
    const origin = typeof req.headers['x-install-id'] === 'string' ? req.headers['x-install-id'].slice(0, 128) : null;
    publishStoreChange(storeId, topics, origin);
  });
  next();
}

/** GET /api/live/events, behind requireAuth. Holds a Server-Sent Events stream open. */
function openStream(req, res) {
  const storeId = Number(req.user?.store_id);
  if (!storeId) return res.status(400).json({ error: 'No store selected' });

  const set = streamsByStore.get(storeId) || new Set();
  if (set.size >= MAX_STREAMS_PER_STORE || totalStreams >= MAX_STREAMS_TOTAL) {
    res.setHeader('Retry-After', '60');
    return res.status(503).json({ error: 'Too many live connections' });
  }

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('Connection', 'keep-alive');
  // nginx and Railway's edge must pass events through, not buffer them.
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  req.socket?.setKeepAlive?.(true);
  req.socket?.setNoDelay?.(true);
  req.socket?.setTimeout?.(0);

  const client = { res, storeId, closed: false, heartbeat: null, expiry: null };
  set.add(client);
  streamsByStore.set(storeId, set);
  totalStreams += 1;

  res.write(`retry: 5000\n\n`);
  writeEvent(client, 'ready', { seq: sequence, at: new Date().toISOString() });

  // A comment line keeps proxies and phone radios from dropping an idle stream.
  client.heartbeat = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      closeClient(client);
    }
  }, HEARTBEAT_MS);
  client.expiry = setTimeout(() => closeClient(client), MAX_STREAM_MS);

  // Both: on a GET either fires on disconnect, but the response's 'close' is
  // the one Node always emits (the request stream may already be finished).
  req.on('close', () => closeClient(client));
  res.on('close', () => closeClient(client));
  res.on('error', () => closeClient(client));
}

/** Ends every stream, so a graceful shutdown is not held open by them. */
function closeAllStreams() {
  for (const set of Array.from(streamsByStore.values())) {
    for (const client of Array.from(set)) closeClient(client);
  }
}

function liveStats() {
  return { stores: streamsByStore.size, streams: totalStreams };
}

module.exports = {
  publishStoreChange,
  publishWritesMiddleware,
  openStream,
  closeAllStreams,
  liveStats,
  topicsForRequest,
};
