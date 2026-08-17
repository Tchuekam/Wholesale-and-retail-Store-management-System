const dgram = require('dgram');
const os = require('os');
const pool = require('../db');

const DISCOVERY_PORT = 4001;
const BROADCAST_INTERVAL_MS = 3000;

let broadcastSocket = null;
let broadcastTimer = null;

function getLocalIPv4Addresses() {
  const addresses = [];
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal && !iface.address.startsWith('169.254.')) {
        addresses.push(iface.address);
      }
    }
  }
  return addresses;
}

async function getHubInfo(port = 4000) {
  let storeName = 'Magida Store';
  let storeId = 1;
  let setupCompleted = false;

  try {
    const { rows } = await pool.query('SELECT id, name, setup_completed FROM stores ORDER BY id ASC LIMIT 1');
    if (rows[0]) {
      storeId = rows[0].id;
      storeName = rows[0].name;
      setupCompleted = Boolean(rows[0].setup_completed);
    }
  } catch {
    // Database might still be initializing
  }

  const ips = getLocalIPv4Addresses();
  return {
    type: 'magida_hub',
    version: '1.0.0',
    store_id: storeId,
    store_name: storeName,
    setup_completed: setupCompleted,
    port: Number(port),
    ips,
    urls: ips.map((ip) => `http://${ip}:${port}`),
    timestamp: Date.now(),
  };
}

function startHubDiscovery(port = 4000) {
  if (broadcastTimer) return;

  try {
    broadcastSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    broadcastSocket.on('error', (err) => {
      // Ignore broadcast socket errors (e.g. if network changes or broadcast is blocked)
      console.warn('[Discovery] Beacon warning:', err.message);
    });

    broadcastSocket.bind(() => {
      try {
        broadcastSocket.setBroadcast(true);
      } catch {
        // Some systems restrict broadcast permission
      }

      broadcastTimer = setInterval(async () => {
        try {
          const info = await getHubInfo(port);
          const message = Buffer.from(JSON.stringify(info));

          // Broadcast to standard 255.255.255.255
          broadcastSocket.send(message, 0, message.length, DISCOVERY_PORT, '255.255.255.255');
        } catch {
          // Silent catch to prevent crash
        }
      }, BROADCAST_INTERVAL_MS);
    });

    console.log(`[Discovery] Hub UDP beacon active on port ${DISCOVERY_PORT}`);
  } catch (err) {
    console.warn('[Discovery] Could not start UDP beacon:', err.message);
  }
}

function stopHubDiscovery() {
  if (broadcastTimer) {
    clearInterval(broadcastTimer);
    broadcastTimer = null;
  }
  if (broadcastSocket) {
    try {
      broadcastSocket.close();
    } catch {}
    broadcastSocket = null;
  }
}

module.exports = {
  startHubDiscovery,
  stopHubDiscovery,
  getHubInfo,
  getLocalIPv4Addresses,
};
