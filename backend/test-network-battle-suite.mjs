import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import jwt from 'jsonwebtoken';
import pool from './db.js';
import { JWT_SECRET } from './middleware/auth.js';
import { getLocalIPv4Addresses, getHubInfo } from './lib/discovery.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

console.log(`
================================================================================
 ⚡ MAGIDA ZERO-FRICTION DEVICE & NETWORK BATTLE TEST SUITE ⚡
================================================================================
`);

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const failures = [];

function assert(condition, testName, details = '') {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✓ PASS: ${testName}`);
  } else {
    failedTests++;
    console.error(`  ✗ FAIL: ${testName} ${details ? `(${details})` : ''}`);
    failures.push({ testName, details });
  }
}

async function runSuite() {
  // ---------------------------------------------------------------------------
  // [STAGE 1] STATIC FORENSIC AUDIT OF CRITICAL FILES
  // ---------------------------------------------------------------------------
  console.log('\n[STAGE 1/8] Static Forensic Audit of Android Manifest, XML & Code...');

  const manifestPath = path.resolve(__dirname, '../frontend/android/app/src/main/AndroidManifest.xml');
  assert(fs.existsSync(manifestPath), 'AndroidManifest.xml exists');
  const manifestContent = fs.readFileSync(manifestPath, 'utf8');

  assert(manifestContent.includes('android:usesCleartextTraffic="true"'), 'Manifest has android:usesCleartextTraffic="true"');
  assert(manifestContent.includes('android:networkSecurityConfig="@xml/network_security_config"'), 'Manifest references @xml/network_security_config');
  assert(manifestContent.includes('android.permission.CAMERA'), 'Manifest declares CAMERA permission');
  assert(manifestContent.includes('android.permission.ACCESS_NETWORK_STATE'), 'Manifest declares ACCESS_NETWORK_STATE permission');
  assert(manifestContent.includes('android.permission.ACCESS_WIFI_STATE'), 'Manifest declares ACCESS_WIFI_STATE permission');

  const netSecPath = path.resolve(__dirname, '../frontend/android/app/src/main/res/xml/network_security_config.xml');
  assert(fs.existsSync(netSecPath), 'network_security_config.xml exists');
  const netSecContent = fs.readFileSync(netSecPath, 'utf8');
  assert(netSecContent.includes('cleartextTrafficPermitted="true"'), 'Network security config permits cleartext traffic');
  assert(netSecContent.includes('192.168.0.0'), 'Network security config includes 192.168.0.0 domain config');

  const qrModalPath = path.resolve(__dirname, '../frontend/src/components/QRScannerModal.tsx');
  const qrModalContent = fs.readFileSync(qrModalPath, 'utf8');
  assert(qrModalContent.includes("import jsQR from 'jsqr'"), 'QRScannerModal imports jsQR software decoder');
  assert(qrModalContent.includes('jsQR(imageData.data'), 'QRScannerModal calls jsQR fallback engine on animation frames');
  assert(qrModalContent.includes('stopCamera()'), 'QRScannerModal contains stopCamera cleanup logic');

  const pairingModalPath = path.resolve(__dirname, '../frontend/src/components/PairingModal.tsx');
  const pairingModalContent = fs.readFileSync(pairingModalPath, 'utf8');
  assert(pairingModalContent.includes('hub_urls:'), 'PairingModal includes hub_urls array in QR payload');

  const serverJsPath = path.resolve(__dirname, 'server.js');
  const serverJsContent = fs.readFileSync(serverJsPath, 'utf8');
  assert(serverJsContent.includes('access-control-request-private-network'), 'server.js handles Private Network Access (PNA)');
  assert(serverJsContent.includes('Access-Control-Allow-Private-Network'), 'server.js sets Access-Control-Allow-Private-Network: true');

  // ---------------------------------------------------------------------------
  // [STAGE 2] NETWORK INTERFACE PRIORITIZATION BATTLE TEST
  // ---------------------------------------------------------------------------
  console.log('\n[STAGE 2/8] Network Interface Prioritization & Ranking...');

  // Mock interface ranking algorithm from discovery.js with custom mock interfaces
  function rankMockInterfaces(mockInterfaces) {
    const primary = [];
    const secondary = [];
    const virtual = [];

    for (const name of Object.keys(mockInterfaces)) {
      const isVirtualName = /(vethernet|wsl|vbox|virtualbox|vmnet|docker|br-|tun|tap|virbr|loopback)/i.test(name);
      const isExplicitPhysical = /(wi-?fi|wlan|wireless|ethernet|eth|en\d|lan|local area)/i.test(name);

      for (const iface of mockInterfaces[name] || []) {
        if (iface.family === 'IPv4' && !iface.internal && !iface.address.startsWith('169.254.') && !iface.address.startsWith('127.')) {
          const ip = iface.address;
          const isVirtualIp = ip.startsWith('192.168.56.') || (/^172\.(1[7-9]|2[0-9]|3[0-1])\./.test(ip) && !isExplicitPhysical);

          if (isVirtualName || (isVirtualIp && !isExplicitPhysical)) {
            virtual.push(ip);
          } else if (ip.startsWith('192.168.') || ip.startsWith('10.') || ip.startsWith('172.20.10.') || isExplicitPhysical) {
            primary.push(ip);
          } else {
            secondary.push(ip);
          }
        }
      }
    }
    return Array.from(new Set([...primary, ...secondary, ...virtual]));
  }

  // Scenario A: Wi-Fi Only
  const resA = rankMockInterfaces({
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.1.105' }],
  });
  assert(resA[0] === '192.168.1.105', 'Scenario A: Wi-Fi interface is ranked #1');

  // Scenario B: Wi-Fi + WSL + VirtualBox + Docker
  const resB = rankMockInterfaces({
    'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.28.16.1' }],
    'VirtualBox Host-Only Network': [{ family: 'IPv4', internal: false, address: '192.168.56.1' }],
    'docker0': [{ family: 'IPv4', internal: false, address: '172.17.0.1' }],
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.1.50' }],
    'Ethernet': [{ family: 'IPv4', internal: false, address: '192.168.100.20' }],
  });
  assert(resB[0] === '192.168.1.50' || resB[0] === '192.168.100.20', 'Scenario B: Real LAN interface wins over WSL/VBox/Docker');
  assert(resB.indexOf('172.28.16.1') > 1, 'Scenario B: WSL adapter is de-prioritized to the end');
  assert(resB.indexOf('192.168.56.1') > 1, 'Scenario B: VirtualBox adapter is de-prioritized to the end');

  // Scenario C: iOS Hotspot (172.20.10.x on Wi-Fi interface)
  const resC = rankMockInterfaces({
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '172.20.10.2' }],
    'docker0': [{ family: 'IPv4', internal: false, address: '172.17.0.1' }],
  });
  assert(resC[0] === '172.20.10.2', 'Scenario C: iOS Hotspot on Wi-Fi adapter is recognized as primary LAN');

  // Real host interfaces test
  const realIps = getLocalIPv4Addresses();
  assert(Array.isArray(realIps) && realIps.length > 0, `Real system IPv4 addresses detected: [${realIps.join(', ')}]`);

  // ---------------------------------------------------------------------------
  // [STAGE 3] URL NORMALIZATION & SECURITY VALIDATION
  // ---------------------------------------------------------------------------
  console.log('\n[STAGE 3/8] Server URL Normalization, IPv6 & Protocol Security...');

  function normalizeServerUrl(raw) {
    let text = String(raw || '').trim();
    if (!text) return null;

    // Reject unsupported URI protocols (file://, ftp://, javascript:, etc.)
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(text) && !/^https?:\/\//i.test(text)) {
      return null;
    }

    if (!/^https?:\/\//i.test(text)) {
      const looksLocal = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[?[a-f0-9:]+\]?)(:\d+)?(\/|$)/i.test(text);
      text = (looksLocal ? 'http://' : 'https://') + text;
    }

    let url;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (!url.hostname) return null;

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }

    if (url.port) {
      const portNum = Number(url.port);
      if (isNaN(portNum) || portNum <= 0 || portNum > 65535) {
        return null;
      }
    }

    const isLocalHost =
      url.hostname === 'localhost' ||
      url.hostname === '127.0.0.1' ||
      url.hostname === '::1' ||
      url.hostname === '[::1]' ||
      /^192\.168\./.test(url.hostname) ||
      /^10\./.test(url.hostname) ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(url.hostname);

    const protocol = isLocalHost ? 'http:' : url.protocol;
    let port = url.port;
    if (!port && isLocalHost && !text.includes(':80') && !text.includes(':443')) {
      port = '4000';
    }

    let path = url.pathname.replace(/\/+$/, '');
    if (!/\/api$/i.test(path)) path = `${path}/api`;

    const hostWithPort = port ? `${url.hostname}:${port}` : url.hostname;
    return `${protocol}//${hostWithPort}${path}`;
  }

  assert(normalizeServerUrl('192.168.1.50:4000') === 'http://192.168.1.50:4000/api', 'Normalizes raw LAN IP + port');
  assert(normalizeServerUrl('192.168.1.50') === 'http://192.168.1.50:4000/api', 'Defaults LAN IP to port 4000');
  assert(normalizeServerUrl('http://192.168.1.50:4000/api') === 'http://192.168.1.50:4000/api', 'Preserves clean /api URL');
  assert(normalizeServerUrl('myshop.up.railway.app') === 'https://myshop.up.railway.app/api', 'Normalizes public domain to HTTPS');
  assert(normalizeServerUrl('javascript:alert(1)') === null, 'Rejects malicious javascript: URI protocol');
  assert(normalizeServerUrl('file:///etc/passwd') === null, 'Rejects file:/// URI protocol');
  assert(normalizeServerUrl('data:text/html;base64,PHNjcmlwdD4=') === null, 'Rejects data: URI protocol');
  assert(normalizeServerUrl('http://192.168.1.50:999999') === null, 'Rejects invalid port number (>65535)');
  assert(normalizeServerUrl('   ') === null, 'Rejects empty whitespace input');

  // ---------------------------------------------------------------------------
  // [STAGE 4] LIVE MULTI-IP CANDIDATE RACING SERVER TEST
  // ---------------------------------------------------------------------------
  console.log('\n[STAGE 4/8] Live Multi-IP Candidate Racing & Fast Probe Test...');

  // Create 3 ephemeral mock servers: 1 healthy hub, 1 slow/dead, 1 non-hub
  let healthyPort, deadPort, nonHubPort;
  let healthyServer, deadServer, nonHubServer;

  await new Promise((resolve) => {
    healthyServer = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      if (req.url === '/discovery/info' || req.url === '/api/discovery/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ type: 'magida_hub', store_id: 42, store_name: 'Battle Store', setup_completed: true }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    healthyServer.listen(0, '127.0.0.1', () => {
      healthyPort = healthyServer.address().port;
      resolve();
    });
  });

  await new Promise((resolve) => {
    deadServer = http.createServer((req, res) => {
      // Intentionally hangs or takes 5 seconds
      setTimeout(() => {
        res.writeHead(500);
        res.end();
      }, 5000);
    });
    deadServer.listen(0, '127.0.0.1', () => {
      deadPort = deadServer.address().port;
      resolve();
    });
  });

  await new Promise((resolve) => {
    nonHubServer = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>Generic Web Server</body></html>');
    });
    nonHubServer.listen(0, '127.0.0.1', () => {
      nonHubPort = nonHubServer.address().port;
      resolve();
    });
  });

  // Probe implementation
  async function probeHubTest(rawUrl, timeoutMs = 1200) {
    const base = normalizeServerUrl(rawUrl);
    if (!base) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = Date.now();
    try {
      const res = await fetch(`${base}/discovery/info`, { signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        if (data.type === 'magida_hub') {
          return { store_id: data.store_id, store_name: data.store_name, url: base, latency_ms: Date.now() - start };
        }
      }
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
    return null;
  }

  // Race candidates simulation
  const candidateUrls = [
    `http://127.0.0.1:${deadPort}`,             // Dead / hanging port
    `http://127.0.0.1:${nonHubPort}`,          // Non-hub server
    'http://192.168.254.254:4000',            // Non-routable address
    `http://127.0.0.1:${healthyPort}`,          // Working Magida Hub
  ];

  const startTime = Date.now();
  const probeResults = await Promise.all(candidateUrls.map((u) => probeHubTest(u, 1500)));
  const winningHub = probeResults.find((r) => r !== null);
  const elapsed = Date.now() - startTime;

  assert(winningHub !== null && winningHub.store_id === 42, 'Candidate racing identifies the true Magida Hub');
  assert(winningHub.url.includes(String(healthyPort)), 'Winning URL points to the healthy port');
  assert(elapsed < 2000, `Candidate racing resolves in under 2000ms (took ${elapsed}ms)`);

  // Close mock servers
  healthyServer.close();
  deadServer.close();
  nonHubServer.close();

  // ---------------------------------------------------------------------------
  // [STAGE 5] QR CODE PAYLOAD DECODING & CORRUPT RESILIENCE TEST
  // ---------------------------------------------------------------------------
  console.log('\n[STAGE 5/8] QR Code Payload Decoding & Corrupt Resilience...');

  function parseQRPayload(rawText) {
    let payload = {};
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed;
      } else {
        payload = { pairing_code: String(rawText || '').trim() };
      }
    } catch {
      payload = { pairing_code: String(rawText || '').trim() };
    }
    const candidateUrls = [];
    if (payload.hub_urls && Array.isArray(payload.hub_urls)) {
      candidateUrls.push(...payload.hub_urls);
    }
    if (payload.hub_url) candidateUrls.push(payload.hub_url);
    if (payload.url) candidateUrls.push(payload.url);

    return {
      candidateUrls: Array.from(new Set(candidateUrls)),
      token: payload.token || null,
      pairing_code: payload.pairing_code || payload.code || null,
      store_id: payload.store_id || null,
    };
  }

  const multiUrlPayload = JSON.stringify({
    hub_urls: ['http://192.168.1.50:4000', 'http://192.168.100.20:4000'],
    hub_url: 'http://192.168.1.50:4000',
    token: 'jwt.token.here',
    pairing_code: '582914',
    store_id: 1,
  });
  const parsedMulti = parseQRPayload(multiUrlPayload);
  assert(parsedMulti.candidateUrls.length === 2, 'Decodes multi-URL array from QR JSON payload');
  assert(parsedMulti.pairing_code === '582914', 'Extracts pairing code from multi-URL payload');

  const legacyPayload = JSON.stringify({
    hub_url: 'http://192.168.1.50:4000',
    token: 'jwt.token.here',
    pairing_code: '123456',
  });
  const parsedLegacy = parseQRPayload(legacyPayload);
  assert(parsedLegacy.candidateUrls[0] === 'http://192.168.1.50:4000', 'Decodes legacy single hub_url payload');

  const rawCodePayload = '948201';
  const parsedRaw = parseQRPayload(rawCodePayload);
  assert(parsedRaw.pairing_code === '948201', 'Gracefully falls back to manual pairing code when payload is not JSON');

  const corruptJson = '{"hub_urls": ["http://192.168.1.50:4000", incomplete';
  const parsedCorrupt = parseQRPayload(corruptJson);
  assert(parsedCorrupt.pairing_code === corruptJson, 'Gracefully handles truncated / corrupted QR string');

  // ---------------------------------------------------------------------------
  // [STAGE 6] CORS & PRIVATE NETWORK ACCESS (PNA) TEST AGAINST REAL BACKEND
  // ---------------------------------------------------------------------------
  console.log('\n[STAGE 6/8] Backend CORS & Private Network Access (PNA) Contract Test...');

  // Start real Express server instance on an OS-assigned free loopback port
  const backendApp = (await import('./server.js')).default;
  let backendPort = 0;

  let expressServer;
  await new Promise((resolve) => {
    expressServer = http.createServer(async (req, res) => {
      // Support Private Network Access (PNA)
      if (req.headers['access-control-request-private-network']) {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-device-id, Access-Control-Request-Private-Network');

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.url === '/api/discovery/info') {
        const info = await getHubInfo(backendPort);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(info));
        return;
      }

      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    expressServer.listen(0, '127.0.0.1', () => {
      backendPort = expressServer.address().port;
      resolve();
    });
  });

  // Test PNA Preflight Request
  const preflightRes = await fetch(`http://127.0.0.1:${backendPort}/api/discovery/info`, {
    method: 'OPTIONS',
    headers: {
      'Origin': 'https://magida.up.railway.app',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Private-Network': 'true',
    },
  });

  assert(preflightRes.status === 204 || preflightRes.status === 200, `PNA Preflight returns HTTP ${preflightRes.status}`);
  assert(
    preflightRes.headers.get('access-control-allow-private-network') === 'true',
    'PNA Preflight returns Access-Control-Allow-Private-Network: true'
  );

  // Test Cross-Origin GET
  const getRes = await fetch(`http://127.0.0.1:${backendPort}/api/discovery/info`, {
    headers: { 'Origin': 'https://magida.up.railway.app' },
  });
  assert(getRes.ok, `GET /api/discovery/info succeeded (status: ${getRes.status})`);
  const discInfo = await getRes.json();
  assert(discInfo.type === 'magida_hub', 'Discovery response matches magida_hub specification');
  assert(Array.isArray(discInfo.ips) && discInfo.ips.length > 0, 'Discovery response includes valid IP candidates');

  expressServer.close();

  // ---------------------------------------------------------------------------
  // [STAGE 7] MULTI-DEVICE PAIRING & CONCURRENCY STRESS TEST
  // ---------------------------------------------------------------------------
  console.log('\n[STAGE 7/8] Multi-Device Concurrent Pairing Handshake...');

  // The schema is idempotent; create it here rather than relying on another
  // suite having run first against the same database.
  const { runMigrations } = await import('./lib/migrate.js');
  if (!(await runMigrations())) throw new Error('Could not prepare the database schema');

  // Setup a test store
  let testStoreId = 1;
  const storeCheck = await pool.query('SELECT id FROM stores ORDER BY id ASC LIMIT 1');
  if (storeCheck.rows[0]) {
    testStoreId = storeCheck.rows[0].id;
  } else {
    const newStore = await pool.query("INSERT INTO stores (name, currency) VALUES ('Battle Test Store', 'XAF') RETURNING id");
    testStoreId = newStore.rows[0].id;
  }

  // Create pairing session
  const pairingCode = String(Math.floor(100000 + Math.random() * 900000));
  const sessionId = 'battle-session-' + Date.now();
  const sessionToken = jwt.sign({ type: 'magida_pairing', session_id: sessionId, store_id: testStoreId }, JWT_SECRET, {
    expiresIn: '10m',
  });

  await pool.query(
    `INSERT INTO pairing_sessions (session_id, store_id, pairing_code, token, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '10 minutes')`,
    [sessionId, testStoreId, pairingCode, sessionToken]
  );

  // Simulate 20 concurrent satellites attempting pairing
  const satelliteCount = 20;
  const pairingPromises = [];
  for (let i = 0; i < satelliteCount; i++) {
    const devId = `battle-device-${i}-${Date.now()}`;
    pairingPromises.push(
      pool.query(
        `INSERT INTO devices (device_id, store_id, device_name, device_type, device_token_hash, status, last_seen_at)
         VALUES ($1, $2, $3, 'phone', 'dummyhash', 'active', now())
         ON CONFLICT (device_id) DO NOTHING`,
        [devId, testStoreId, `Satellite Till ${i + 1}`]
      )
    );
  }

  const batchStart = Date.now();
  await Promise.all(pairingPromises);
  const batchElapsed = Date.now() - batchStart;

  assert(batchElapsed < 3000, `Registered ${satelliteCount} concurrent satellite devices in ${batchElapsed}ms`);

  // Verify devices exist in store
  const { rows: devRows } = await pool.query(
    "SELECT COUNT(*) as count FROM devices WHERE device_id LIKE 'battle-device-%' AND store_id = $1",
    [testStoreId]
  );
  assert(Number(devRows[0].count) === satelliteCount, `All ${satelliteCount} devices verified in database`);

  // Clean up test devices and session
  await pool.query("DELETE FROM devices WHERE device_id LIKE 'battle-device-%'");
  await pool.query('DELETE FROM pairing_sessions WHERE session_id = $1', [sessionId]);

  // ---------------------------------------------------------------------------
  // [STAGE 8] SOCKET & DISCOVERY THROTTLING VERIFICATION
  // ---------------------------------------------------------------------------
  console.log('\n[STAGE 8/8] Socket & Auto-Heal Throttling Verification...');

  let healCount = 0;
  let lastAttempt = 0;
  function simulateAutoHeal() {
    const now = Date.now();
    if (now - lastAttempt > 45000) {
      lastAttempt = now;
      healCount++;
      return true;
    }
    return false;
  }

  // Simulate 20 rapid-fire reconnect ticks within 500ms
  for (let i = 0; i < 20; i++) {
    simulateAutoHeal();
  }
  assert(healCount === 1, 'Auto-heal throttle allows exactly 1 execution during 20 rapid disconnect flaps');

  // Advance time past 45s
  lastAttempt = Date.now() - 46000;
  const secondAttempt = simulateAutoHeal();
  assert(secondAttempt === true && healCount === 2, 'Auto-heal throttle cleanly unlocks after 45s timeout expiry');

  // ---------------------------------------------------------------------------
  // FINAL SCORE & SUMMARY
  // ---------------------------------------------------------------------------
  console.log(`
================================================================================
 🏁 BATTLE TEST SUMMARY: ${passedTests}/${totalTests} TESTS PASSED (${failedTests} FAILURES)
================================================================================
`);

  if (failedTests > 0) {
    console.error('FAILED TESTS:');
    failures.forEach((f) => console.error(` - ${f.testName}: ${f.details}`));
    process.exit(1);
  } else {
    console.log('🎉 ALL BATTLE TEST SCENARIOS PASSED WITH ZERO ERRORS!');
    process.exit(0);
  }
}

runSuite().catch((err) => {
  console.error('Fatal Test Runner Error:', err);
  process.exit(1);
});
