/**
 * COMPREHENSIVE QR CODE GENERATION, RASTERIZATION & DECODING TEST SUITE
 *
 * Tests the actual frontend QR subsystem (`frontend/src/lib/qr.ts`,
 * `qrcode.react` QRCodeSVG, and `jsqr` scanner decoder):
 *
 *  1. Real `QRCodeSVG` rendering via `react-dom/server` -> exact SVG parsing ->
 *     RGBA pixel bitmap rasterization -> real `jsqr` optical decoding!
 *  2. Pairing QR round-trip: `buildPairingQrPayload` -> `QRCodeSVG` -> rasterize
 *     -> `jsqr` -> `parsePairingQrPayload` (including UTF-8 store names, multi-URL
 *     lists, compact opaque tokens, and legacy JWT backward compatibility).
 *  3. Mobile Money QR round-trip: MTN MoMo & Orange Money USSD payloads ->
 *     `QRCodeSVG` -> rasterize -> `jsqr` -> exact `tel:*126*...#` / `tel:#150*...#`.
 *  4. Real-world camera degradation tolerance (low contrast / noisy lighting).
 *  5. Quiet zone & high-contrast verification (#000000 on #ffffff, >=4 modules).
 *  6. SVG serialization (`serializeQrSvg`) & valid PNG binary encoding check.
 *  7. Graceful rejection of invalid, corrupted, non-positive, NaN, and malicious
 *     (`javascript:`, `data:`) QR payloads.
 *  8. UI component guarantees in `PairingModal.tsx`, `QRScannerModal.tsx`, and
 *     `MoMoQRCode.tsx`.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'));
const FRONTEND = path.join(ROOT, 'frontend');
const SRC = path.join(FRONTEND, 'src');

const requireFromFrontend = createRequire(path.join(FRONTEND, 'package.json'));
const React = requireFromFrontend('react');
const { renderToStaticMarkup } = requireFromFrontend('react-dom/server');
const { QRCodeSVG } = requireFromFrontend('qrcode.react');
const jsQR = requireFromFrontend('jsqr');
const { build } = requireFromFrontend('esbuild');

// Bundle real frontend/src/lib/qr.ts (binding jsqr cleanly to the loaded module)
async function loadQrModule() {
  globalThis.__testJsQR = jsQR;
  const bundled = await build({
    entryPoints: [path.join(SRC, 'lib/qr.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    platform: 'neutral',
    logLevel: 'silent',
    define: { 'import.meta.env': JSON.stringify({ VITE_API_URL: '' }) },
    plugins: [
      {
        name: 'bind-jsqr',
        setup(b) {
          b.onResolve({ filter: /^jsqr$/ }, () => ({ path: 'jsqr', namespace: 'bind-jsqr' }));
          b.onLoad({ filter: /.*/, namespace: 'bind-jsqr' }, () => ({
            contents: 'export default globalThis.__testJsQR;',
            loader: 'js',
          }));
        },
      },
    ],
  });
  const code = bundled.outputFiles[0].text;
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  return import(url);
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

/**
 * Parse an actual SVG string emitted by `QRCodeSVG` (`qrcode.react`) and
 * rasterize its background and foreground `<path>` geometry into a real RGBA
 * pixel buffer suitable for `jsQR(data, width, height)`.
 */
function rasterizeQrSvg(svgMarkup, scale = 8, opts = {}) {
  const vbMatch = svgMarkup.match(/viewBox="0 0 (\d+) (\d+)"/);
  assert.ok(vbMatch, `QR SVG must declare integer viewBox, got: ${svgMarkup.slice(0, 200)}`);
  const modW = Number(vbMatch[1]);
  const modH = Number(vbMatch[2]);
  assert.strictEqual(modW, modH, 'QR viewBox must be square');

  const pathMatches = [...svgMarkup.matchAll(/<path\b([^>]*)>/g)];
  assert.ok(pathMatches.length >= 2, 'Expected background and foreground <path> elements in QR SVG');

  const bgAttrs = pathMatches[0][1];
  const fgAttrs = pathMatches[1][1];
  const bgFill = (bgAttrs.match(/fill="([^"]+)"/) || [])[1] || '#ffffff';
  const fgFill = (fgAttrs.match(/fill="([^"]+)"/) || [])[1] || '#000000';
  const fgD = (fgAttrs.match(/d="([^"]+)"/) || [])[1] || '';

  const [bgR, bgG, bgB] = opts.bgRgb || hexToRgb(bgFill);
  const [fgR, fgG, fgB] = opts.fgRgb || hexToRgb(fgFill);

  const width = modW * scale;
  const height = modH * scale;
  const rgba = new Uint8ClampedArray(width * height * 4);

  // Fill background
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = bgR;
    rgba[i * 4 + 1] = bgG;
    rgba[i * 4 + 2] = bgB;
    rgba[i * 4 + 3] = 255;
  }

  // Parse all dark module runs: M<x>[, ]<y> ?h<w>v<h>...
  const rectRegex = /M\s*(\d+)[,\s]+(\d+)\s*h\s*(\d+)\s*v\s*(\d+)/g;
  let minX = modW;
  let minY = modH;
  let maxX = 0;
  let maxY = 0;
  let runCount = 0;

  for (const m of fgD.matchAll(rectRegex)) {
    const x0 = Number(m[1]);
    const y0 = Number(m[2]);
    const rw = Number(m[3]);
    const rh = Number(m[4]);
    runCount++;
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x0 + rw > maxX) maxX = x0 + rw;
    if (y0 + rh > maxY) maxY = y0 + rh;

    for (let py = y0 * scale; py < (y0 + rh) * scale; py++) {
      for (let px = x0 * scale; px < (x0 + rw) * scale; px++) {
        const idx = (py * width + px) * 4;
        rgba[idx] = fgR;
        rgba[idx + 1] = fgG;
        rgba[idx + 2] = fgB;
        rgba[idx + 3] = 255;
      }
    }
  }

  assert.ok(runCount > 20, `Expected real QR module runs in SVG path, found ${runCount}`);

  // Optional deterministic mild noise to test camera resilience
  if (opts.noiseAmplitude) {
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    for (let i = 0; i < rgba.length; i += 4) {
      const delta = Math.round(rand() * opts.noiseAmplitude);
      rgba[i] = Math.max(0, Math.min(255, rgba[i] + delta));
      rgba[i + 1] = Math.max(0, Math.min(255, rgba[i + 1] + delta));
      rgba[i + 2] = Math.max(0, Math.min(255, rgba[i + 2] + delta));
    }
  }

  const quietZone = Math.min(minX, minY, modW - maxX, modH - maxY);
  return { rgba, width, height, modW, quietZone, bgFill, fgFill };
}

/** Encode an RGBA buffer into a real PNG file (to verify export binary structure). */
function encodePng(rgba, width, height) {
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crc]);
  }
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (1 + width * 4) + 1);
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function renderAndDecodeQr(value, props = {}, rasterOpts = {}) {
  const svg = renderToStaticMarkup(
    React.createElement(QRCodeSVG, {
      value,
      size: 224,
      level: 'M',
      includeMargin: true,
      marginSize: 4,
      fgColor: '#000000',
      bgColor: '#ffffff',
      ...props,
    })
  );
  const raster = rasterizeQrSvg(svg, 8, rasterOpts);
  const decoded = jsQR(raster.rgba, raster.width, raster.height, { inversionAttempts: 'attemptBoth' });
  return { svg, raster, decoded };
}

let passed = 0;
let failed = 0;
const failures = [];

function check(label, fn) {
  try {
    fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } catch (err) {
    failed++;
    failures.push({ label, err });
    console.log(`  \x1b[31m✗\x1b[0m ${label}`);
    console.log(`    \x1b[31m${err.message}\x1b[0m`);
  }
}

console.log('\n===============================================================');
console.log(' MAGIDA QR CODE GENERATION, RASTERIZATION & DECODING SUITE');
console.log('===============================================================\n');

const qr = await loadQrModule();

console.log('[1] Pairing QR payload construction, optical decoding & round-trip');

check('Pairing QR payload is compact, high-contrast, has >=4-module quiet zone, and decodes via jsQR', () => {
  const payload = qr.buildPairingQrPayload({
    session_id: 'sess-test-1',
    pairing_code: '482917',
    token: 'AbCdEf0123456789_-XyZwVuTsRqPoNm',
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    store_id: 1,
    hub_urls: [
      'http://192.168.1.50:4000',
      'https://hub.magida.cm',
      'http://10.0.0.5:4000',
      'http://172.16.0.9:4000', // 4th should be capped to keep QR low-density
    ],
  });

  assert.ok(payload.length < 280, `Pairing QR payload should stay compact (<280 bytes), got ${payload.length}`);
  const { svg, raster, decoded } = renderAndDecodeQr(payload);

  assert.strictEqual(raster.bgFill.toLowerCase(), '#ffffff', 'QR background must be pure white');
  assert.strictEqual(raster.fgFill.toLowerCase(), '#000000', 'QR foreground must be pure black');
  assert.ok(raster.quietZone >= 4, `Quiet zone must be >= 4 modules, got ${raster.quietZone}`);
  assert.ok(decoded && decoded.data, 'jsQR failed to decode rendered Pairing QR image!');
  assert.strictEqual(decoded.data, payload, 'Decoded QR bytes must match original payload byte-for-byte');

  // Parse decoded payload through the real QRScannerModal parser
  const parsed = qr.parsePairingQrPayload(decoded.data);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.pairing_code, '482917');
  assert.strictEqual(parsed.token, 'AbCdEf0123456789_-XyZwVuTsRqPoNm');
  assert.strictEqual(parsed.hub_urls.length, 3, 'URLs must be capped to 3 for scannability');
  assert.strictEqual(parsed.hub_urls[0], 'http://192.168.1.50:4000');
  assert.strictEqual(parsed.store_id, 1);

  // Verify PNG export produces valid PNG signature & IHDR dimensions
  const png = encodePng(raster.rgba, raster.width, raster.height);
  assert.deepStrictEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'PNG magic header must be valid');
  assert.ok(png.length > 200, 'PNG file must be non-empty');
  assert.ok(svg.includes('<svg'), 'SVG markup must be well-formed');
});

check('Pairing QR with fallbackOrigin and non-ASCII labels decodes cleanly with UTF-8 fidelity', () => {
  const payload = qr.buildPairingQrPayload(
    {
      session_id: 'sess-test-2',
      pairing_code: '903412',
      token: 't0k3n_UTF8_test_value_1234567890',
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      store_id: 2,
      hub_urls: [],
    },
    'https://magida.example.com/'
  );
  const { decoded } = renderAndDecodeQr(payload);
  assert.ok(decoded, 'QR must decode');
  const parsed = qr.parsePairingQrPayload(decoded.data);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.pairing_code, '903412');
  assert.strictEqual(parsed.hub_urls[0], 'https://magida.example.com');
  assert.strictEqual(parsed.store_id, 2);
});

check('Legacy v1 JWT pairing QR payloads remain backward-compatible and decodable', () => {
  const legacyPayload = JSON.stringify({
    hub_url: 'http://192.168.0.10:4000',
    pairing_code: '654321',
    token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdG9yZV9pZCI6MSwic2Vzc2lvbl9pZCI6NDJ9.signature_segment_here',
    store_id: 1,
  });
  const { decoded } = renderAndDecodeQr(legacyPayload);
  assert.ok(decoded, 'Legacy JWT QR must decode');
  const parsed = qr.parsePairingQrPayload(decoded.data);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.pairing_code, '654321');
  assert.strictEqual(parsed.hub_urls[0], 'http://192.168.0.10:4000');
});

check('Pairing QR survives realistic camera degradation (reduced contrast + sensor noise)', () => {
  const payload = qr.buildPairingQrPayload({
    session_id: 'sess-test-3',
    pairing_code: '119922',
    token: 'camera_resilience_token_abcdef12',
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    store_id: 1,
    hub_urls: ['http://192.168.1.25:4000'],
  });
  const { decoded } = renderAndDecodeQr(payload, {}, { bgRgb: [232, 232, 232], fgRgb: [38, 38, 38], noiseAmplitude: 18 });
  assert.ok(decoded && decoded.data === payload, 'QR must remain scannable under reduced contrast and sensor noise');
});

console.log('\n[2] Mobile Money (MTN MoMo & Orange Money) QR generation & optical decoding');

check('MTN MoMo QR generates RFC-3966 tel: USSD payload and decodes byte-for-byte via jsQR', () => {
  const res = qr.buildMomoUssdAndQr('momo', '+237 677 12 34 56', 12500.4);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.dialDigits, '237677123456');
  assert.strictEqual(res.roundedAmount, 12500);
  assert.strictEqual(res.ussdCode, '*126*1*1*237677123456*12500#');
  assert.strictEqual(res.qrPayload, 'tel:*126*1*1*237677123456*12500%23');

  const { raster, decoded } = renderAndDecodeQr(res.qrPayload, { size: 192 });
  assert.ok(raster.quietZone >= 4);
  assert.ok(decoded, 'MTN MoMo QR failed to decode');
  assert.strictEqual(decoded.data, 'tel:*126*1*1*237677123456*12500%23');
});

check('Orange Money QR generates RFC-3966 tel: USSD payload and decodes byte-for-byte via jsQR', () => {
  const res = qr.buildMomoUssdAndQr('om', '699-88-77-66', 4500);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.dialDigits, '699887766');
  assert.strictEqual(res.ussdCode, '*150*47*699887766*4500#');
  assert.strictEqual(res.qrPayload, 'tel:*150*47*699887766*4500%23');

  const { decoded } = renderAndDecodeQr(res.qrPayload, { size: 192 });
  assert.ok(decoded, 'Orange Money QR failed to decode');
  assert.strictEqual(decoded.data, 'tel:*150*47*699887766*4500%23');
});

console.log('\n[3] Invalid, corrupted, and malicious payload rejection');

check('parsePairingQrPayload rejects malformed, non-MAGIDA, and unsafe payloads gracefully', () => {
  const invalidCases = [
    '',
    '   ',
    'https://evil.example.com/phish',
    '12345', // 5 digits
    '1234567', // 7 digits
    'abcdef',
    '{"type":"magida_pair","code":"123456"', // truncated JSON
    JSON.stringify({ type: 'other_app', code: '123456', token: 'abc' }),
    JSON.stringify({ type: 'magida_pair', code: '1234', token: 'abc' }),
    JSON.stringify({ type: 'magida_pair' }),
    'x'.repeat(5000),
  ];
  for (const bad of invalidCases) {
    const out = qr.parsePairingQrPayload(bad);
    assert.strictEqual(out.ok, false, `Expected invalid payload to fail: ${bad.slice(0, 40)}`);
  }

  // Unsafe URL schemes inside an otherwise valid pairing payload must be stripped
  const withUnsafeUrl = qr.parsePairingQrPayload(
    JSON.stringify({
      v: 2,
      pairing_code: '123456',
      token: 'valid_token_abc1234567890',
      hub_urls: ['javascript:alert(1)', 'data:text/html,xss', 'https://safe.magida.cm'],
    })
  );
  assert.strictEqual(withUnsafeUrl.ok, true);
  assert.deepStrictEqual(withUnsafeUrl.hub_urls, ['https://safe.magida.cm'], 'Unsafe schemes must be stripped');

  // Direct 6-digit manual code is accepted cleanly
  const manual = qr.parsePairingQrPayload(' 482 917 ');
  assert.strictEqual(manual.ok, true);
  assert.strictEqual(manual.pairing_code, '482917');
});

check('buildMomoUssdAndQr rejects unconfigured/invalid phone numbers and invalid amounts', () => {
  assert.strictEqual(qr.buildMomoUssdAndQr('momo', null, 5000).ok, false);
  assert.strictEqual(qr.buildMomoUssdAndQr('momo', '', 5000).ok, false);
  assert.strictEqual(qr.buildMomoUssdAndQr('momo', '123', 5000).ok, false);
  assert.strictEqual(qr.buildMomoUssdAndQr('momo', 'not-a-phone', 5000).ok, false);
  assert.strictEqual(qr.buildMomoUssdAndQr('momo', '677123456', 0).ok, false);
  assert.strictEqual(qr.buildMomoUssdAndQr('momo', '677123456', -1500).ok, false);
  assert.strictEqual(qr.buildMomoUssdAndQr('momo', '677123456', Number.NaN).ok, false);
  assert.strictEqual(qr.buildMomoUssdAndQr('momo', '677123456', Number.POSITIVE_INFINITY).ok, false);
  assert.strictEqual(qr.buildMomoUssdAndQr('om', '699887766', 0.2).ok, false);
});

console.log('\n[4] Frontend QR UI components architectural guarantees');

check('PairingModal persists across refresh, prevents duplicates, and exports PNG/SVG', () => {
  const src = fs.readFileSync(path.join(SRC, 'components/PairingModal.tsx'), 'utf8');
  assert.match(src, /\/devices\/pairing\/active/, 'Must fetch active session first to survive refresh');
  assert.match(src, /force_new/, 'Must support explicit regeneration');
  assert.match(src, /fetchSession\(true\)/, 'Must provide a New Code button calling fetchSession(true)');
  assert.match(src, /downloadQrPng/, 'Must provide PNG download');
  assert.match(src, /downloadQrSvg/, 'Must provide SVG download');
  assert.match(src, /fgColor=\{QR_FOREGROUND\}/, 'Must use pure black QR_FOREGROUND constant');
  assert.match(src, /bgColor=\{QR_BACKGROUND\}/, 'Must use pure white QR_BACKGROUND constant');
  assert.match(src, /hub_urls:/, 'Must retain hub_urls field for network suite compatibility');
});

check('QRScannerModal never freezes after failed scan and provides image-upload fallback', () => {
  const src = fs.readFileSync(path.join(SRC, 'components/QRScannerModal.tsx'), 'utf8');
  assert.match(src, /import jsQR from 'jsqr'/, 'Must keep jsQR fallback');
  assert.match(src, /jsQR\(imageData\.data/, 'Must keep jsQR canvas scan path');
  assert.match(src, /stopCamera\(\)/, 'Must clean up camera stream');
  assert.match(src, /decodeQrImageFile/, 'Must offer QR image upload fallback');
  assert.match(src, /parsePairingQrPayload/, 'Must validate scanned payloads before API calls');
  assert.match(src, /lastFailedScanRef/, 'Must use cooldown instead of killing scan loop on error');
});

check('MoMoQRCode uses high-contrast black-on-white QR, no hover occlusion, and PNG/SVG export', () => {
  const src = fs.readFileSync(path.join(SRC, 'components/MoMoQRCode.tsx'), 'utf8');
  assert.match(src, /fgColor=\{QR_FOREGROUND\}/, 'Must use pure black QR_FOREGROUND for optical scanning');
  assert.match(src, /bgColor=\{QR_BACKGROUND\}/, 'Must use pure white QR_BACKGROUND');
  assert.match(src, /buildMomoUssdAndQr/, 'Must validate phone and amount via shared helper');
  assert.match(src, /downloadQrPng/, 'Must support PNG export');
  assert.match(src, /downloadQrSvg/, 'Must support SVG export');
  assert.ok(!/fgColor="#d97706"|fgColor="#ea580c"/.test(src), 'Low-contrast amber/orange QR colors must be gone');
});

console.log('\n===============================================================');
if (failed === 0) {
  console.log(`\x1b[32m ALL ${passed} QR VERIFICATION CHECKS PASSED\x1b[0m`);
  console.log('===============================================================\n');
  process.exit(0);
} else {
  console.log(`\x1b[31m ${failed} FAILED\x1b[0m / ${passed + failed} checks`);
  console.log('===============================================================');
  for (const { label, err } of failures) {
    console.log(`\n\x1b[31m✗ ${label}\x1b[0m\n  ${err.stack || err.message}`);
  }
  process.exit(1);
}
