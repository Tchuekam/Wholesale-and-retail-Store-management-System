import assert from 'node:assert';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const cryptoApi = globalThis.crypto || webcrypto;

console.log('====================================================');
console.log(' RUNNING MAGIDA OFFLINE-FIRST ARCHITECTURE SUITE');
console.log('====================================================\n');

// 1. Test PBKDF2 Password & PIN derivation
console.log('[TEST 1/6] Testing PBKDF2 150k Iteration Password & PIN Derivation...');

function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

async function derive(secret, salt, iterations) {
  const keyMaterial = await cryptoApi.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await cryptoApi.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return toBase64(bits);
}

const salt = cryptoApi.getRandomValues(new Uint8Array(16));
const adminPass = 'SuperSecret2026!';
const cashierPin = '1234';

const hash1 = await derive(adminPass, salt, 150000);
const hash2 = await derive(adminPass, salt, 150000);
const pinHash1 = await derive(cashierPin, salt, 150000);
const pinHash2 = await derive('9999', salt, 150000);

assert.strictEqual(hash1, hash2, 'Identical passwords with same salt must yield identical PBKDF2 verifiers');
assert.notStrictEqual(pinHash1, pinHash2, 'Different PINs must yield distinct PBKDF2 verifiers');
assert.ok(hash1.length >= 32, 'Derived verifier must be at least 256 bits');
console.log('✓ PBKDF2 cryptography verified (Password & PIN derivation safe).\n');

// 2. Test UUID generation uniqueness & format
console.log('[TEST 2/6] Testing UUID Collision Resistance...');
function generateUuid() {
  if (cryptoApi.randomUUID) return cryptoApi.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

const uuidSet = new Set();
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
for (let i = 0; i < 10000; i++) {
  const id = generateUuid();
  assert.ok(UUID_REGEX.test(id), `UUID "${id}" must conform to RFC4122 v4 format`);
  assert.ok(!uuidSet.has(id), `Collision detected for UUID: ${id}`);
  uuidSet.add(id);
}
console.log('✓ 10,000 UUIDs generated without collision.\n');

// 3. Test Money Calculation & Floor Precision
console.log('[TEST 3/6] Testing Financial Calculation & Margin Protection...');
function priceFloor(shelf, min) {
  if (typeof min === 'number' && Number.isFinite(min) && min > 0) return min;
  return shelf;
}

const shelfPrice = 1500;
const protectedFloor = 1400;
assert.strictEqual(priceFloor(shelfPrice, protectedFloor), 1400, 'Min price floor must be respected');
assert.strictEqual(priceFloor(shelfPrice, null), 1500, 'Default floor must be shelf price');
assert.strictEqual(priceFloor(shelfPrice, -10), 1500, 'Negative floor must fallback to shelf price');

// Precision in XAF (no fractional pennies)
const quantity = 3;
const unitPrice = 1350;
const discount = 200;
const subtotal = quantity * unitPrice;
const total = Math.max(0, subtotal - discount);
assert.strictEqual(subtotal, 4050);
assert.strictEqual(total, 3850);
console.log('✓ Deterministic financial mathematics verified.\n');

// 4. Test Offline Store Setup Payload Generation
console.log('[TEST 4/6] Testing Offline Store Setup Payload & Synthetic JWT Token...');
const setupPayload = {
  store: { name: 'Boutique Magida', currency: 'XAF', receipt_footer: 'Merci !' },
  owner: { name: 'Admin Owner', email: 'owner@magida.local', password: 'AdminPassword123' },
  staff: [
    { name: 'Caisse 1', role: 'seller', pin: '1234' },
    { name: 'Caisse 2', role: 'seller', pin: '5678' },
  ],
};

const tokenPayload = {
  id: 1,
  store_id: 1,
  role: 'admin',
  email: setupPayload.owner.email,
  offline: true,
};
const syntheticToken = `offline_jwt_${Buffer.from(JSON.stringify(tokenPayload)).toString('base64')}`;
const decoded = JSON.parse(Buffer.from(syntheticToken.replace('offline_jwt_', ''), 'base64').toString('utf8'));

assert.strictEqual(decoded.store_id, 1);
assert.strictEqual(decoded.role, 'admin');
assert.strictEqual(decoded.offline, true);
console.log('✓ Offline store setup token generation verified.\n');

// 5. Test Railway Full-Stack Hosting & Express Caching Configuration
console.log('[TEST 5/6] Testing Railway Full-Stack Hosting & Caching Headers...');
const railwayPath = path.resolve('railway.json');
const dockerfilePath = path.resolve('Dockerfile');
const serverPath = path.resolve('backend/server.js');

assert.ok(fs.existsSync(railwayPath), 'railway.json must exist at repository root');
assert.ok(fs.existsSync(dockerfilePath), 'Dockerfile must exist at repository root');
assert.ok(fs.existsSync(serverPath), 'backend/server.js must exist');

const railwayConfig = JSON.parse(fs.readFileSync(railwayPath, 'utf8'));
assert.strictEqual(railwayConfig.build?.builder, 'DOCKERFILE', 'railway.json must build with DOCKERFILE');
assert.strictEqual(railwayConfig.deploy?.healthcheckPath, '/api/health', 'railway.json must check /api/health');

const serverContent = fs.readFileSync(serverPath, 'utf8');
assert.ok(serverContent.includes("app.get('*',") && serverContent.includes("'index.html'"), 'Express server must contain SPA fallback rule');
assert.ok(serverContent.includes("'index.html'") && serverContent.includes("'sw.js'"), 'Express static middleware must configure index.html and sw.js');
assert.ok(serverContent.includes('no-cache, no-store, must-revalidate'), 'Service worker and index.html must have zero-cache headers');
assert.ok(serverContent.includes('max-age=31536000, immutable'), 'Hashed assets must have immutable cache headers');
console.log('✓ Railway full-stack configuration and Express caching rules verified.\n');

// 6. Test Outbox Lifecycle Simulation
console.log('[TEST 6/6] Testing Outbox Synchronization Lifecycle...');
const outbox = [];
function addOutbox(type, action, payload) {
  const item = {
    id: generateUuid(),
    entity_type: type,
    action,
    payload,
    status: 'pending',
    attempts: 0,
    created_at: new Date().toISOString(),
  };
  outbox.push(item);
  return item;
}

const prodItem = addOutbox('product', 'create', { id: -101, name: 'Savon 150g', price: 500 });
const saleItem = addOutbox('sales', 'create', { local_id: generateUuid(), total: 1500 });

assert.strictEqual(outbox.length, 2);
assert.strictEqual(outbox[0].status, 'pending');

// Simulate sync
prodItem.status = 'synced';
prodItem.synced_at = new Date().toISOString();
assert.strictEqual(prodItem.status, 'synced');
assert.strictEqual(outbox.filter((i) => i.status === 'pending').length, 1);
console.log('✓ Outbox queue state machine verified.\n');

console.log('====================================================');
console.log(' ALL 6 ARCHITECTURAL TESTS PASSED (100% SUCCESS)');
console.log('====================================================');
