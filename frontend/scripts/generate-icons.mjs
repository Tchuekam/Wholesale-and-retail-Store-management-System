/**
 * Rasterise the app icon to PNG.
 *
 * iOS ignores the web manifest's SVG icon and Android prefers a maskable PNG, so
 * an installed app needs real bitmaps. Rather than add an image toolchain, this
 * draws the same shopping-bag mark as public/favicon.svg with plain maths and
 * writes the PNGs with Node's built-in zlib.
 *
 *   node scripts/generate-icons.mjs
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

const GREEN = [0x1b, 0x43, 0x32];
const PAPER = [0xfa, 0xf9, 0xf6];
const AMBER = [0xe8, 0xa3, 0x3d];

/** Coverage of a shape at a pixel, sampled 3×3 for cheap antialiasing. */
function coverage(x, y, test) {
  let hits = 0;
  for (let sy = 0; sy < 3; sy++) {
    for (let sx = 0; sx < 3; sx++) {
      if (test(x + (sx + 0.5) / 3, y + (sy + 0.5) / 3)) hits++;
    }
  }
  return hits / 9;
}

function blend(dst, src, alpha) {
  for (let i = 0; i < 3; i++) dst[i] = Math.round(dst[i] * (1 - alpha) + src[i] * alpha);
}

/**
 * Icon geometry in the 64×64 space of favicon.svg, scaled to `size`.
 *
 * `maskable` insets the artwork so Android's maskable crop cannot clip it.
 * `foreground` draws the mark alone on transparency for an Android adaptive
 * icon, whose background is a flat colour layer underneath — inset far enough
 * that the launcher's circle/squircle crop still leaves the bag whole.
 */
function drawIcon(size, { maskable = false, foreground = false } = {}) {
  const pixels = Buffer.alloc(size * size * 4);
  const inset = foreground ? size * 0.26 : maskable ? size * 0.1 : 0;
  const art = size - inset * 2;
  const u = art / 64; // one SVG unit in device pixels
  const ox = inset;
  const oy = inset;

  const radius = maskable ? size / 2 : 14 * u; // full circle bleed for maskable

  const roundedRect = (px, py) => {
    if (maskable) return true; // background fills the whole canvas
    const x = px - ox;
    const y = py - oy;
    if (x < 0 || y < 0 || x > art || y > art) return false;
    const cx = Math.min(Math.max(x, radius), art - radius);
    const cy = Math.min(Math.max(y, radius), art - radius);
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
  };

  // Bag body: tapered from y=24 to y=47.5 in SVG units.
  const bagBody = (px, py) => {
    const x = (px - ox) / u;
    const y = (py - oy) / u;
    if (y < 24 || y > 47.5) return false;
    const t = (y - 24) / 23.5;
    const left = 16 + 2.5 * t;
    const right = 48 - 2.5 * t;
    return x >= left && x <= right;
  };

  // Handle: 3.5-unit-thick arc from y=21 up over the top of the bag.
  const handle = (px, py) => {
    const x = (px - ox) / u;
    const y = (py - oy) / u;
    if (y > 24) return false;
    const dx = x - 32;
    const dy = y - 21;
    const r = Math.hypot(dx, dy);
    return dy <= 0 && r >= 10 - 1.75 && r <= 10 + 1.75;
  };

  const dot = (cx, cy) => (px, py) => {
    const x = (px - ox) / u;
    const y = (py - oy) / u;
    return (x - cx) ** 2 + (y - cy) ** 2 <= 2.5 ** 2;
  };

  const dotLeft = dot(26, 34);
  const dotRight = dot(38, 34);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const mark = Math.max(coverage(x, y, bagBody), coverage(x, y, handle));
      const dots = Math.max(coverage(x, y, dotLeft), coverage(x, y, dotRight));

      if (foreground) {
        const alpha = Math.max(mark, dots);
        if (alpha <= 0) continue;
        const rgb = [...PAPER];
        blend(rgb, AMBER, dots);
        pixels[i] = rgb[0];
        pixels[i + 1] = rgb[1];
        pixels[i + 2] = rgb[2];
        pixels[i + 3] = Math.round(alpha * 255);
        continue;
      }

      const bg = coverage(x, y, roundedRect);
      if (bg <= 0) continue;

      const rgb = [...GREEN];
      blend(rgb, PAPER, mark);
      blend(rgb, AMBER, dots);

      pixels[i] = rgb[0];
      pixels[i + 1] = rgb[1];
      pixels[i + 2] = rgb[2];
      pixels[i + 3] = Math.round(bg * 255);
    }
  }
  return pixels;
}

/* --- Minimal PNG writer (RGBA, 8-bit, no interlace) --- */

function crc32(buf) {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function encodePng(size, pixels) {
  const stride = size * 4;
  // One filter byte (0 = none) per scanline.
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const TARGETS = [
  { file: 'pwa-192.png', size: 192, maskable: false },
  { file: 'pwa-512.png', size: 512, maskable: false },
  { file: 'pwa-maskable-512.png', size: 512, maskable: true },
  { file: 'apple-touch-icon.png', size: 180, maskable: false },
];

mkdirSync(OUT_DIR, { recursive: true });
for (const { file, size, maskable } of TARGETS) {
  writeFileSync(join(OUT_DIR, file), encodePng(size, drawIcon(size, { maskable })));
  console.log(`wrote public/${file} (${size}×${size})`);
}

/* --- Android launcher icons --- */

// The APK ships its own launcher icons; the web manifest's are not used there.
// Densities are the standard mdpi→xxxhdpi ladder: 48dp for the legacy icon,
// 108dp for the adaptive icon's foreground layer.
const ANDROID_RES = join(dirname(fileURLToPath(import.meta.url)), '..', 'android', 'app', 'src', 'main', 'res');
const DENSITIES = [
  { dir: 'mipmap-mdpi', scale: 1 },
  { dir: 'mipmap-hdpi', scale: 1.5 },
  { dir: 'mipmap-xhdpi', scale: 2 },
  { dir: 'mipmap-xxhdpi', scale: 3 },
  { dir: 'mipmap-xxxhdpi', scale: 4 },
];

if (existsSync(ANDROID_RES)) {
  for (const { dir, scale } of DENSITIES) {
    const out = join(ANDROID_RES, dir);
    mkdirSync(out, { recursive: true });

    const legacy = Math.round(48 * scale);
    const png = encodePng(legacy, drawIcon(legacy));
    writeFileSync(join(out, 'ic_launcher.png'), png);
    // Round-icon launchers get the same art: the mark is already centred inside
    // its own rounded plate, so a circular crop takes nothing off it.
    writeFileSync(join(out, 'ic_launcher_round.png'), png);

    const adaptive = Math.round(108 * scale);
    writeFileSync(
      join(out, 'ic_launcher_foreground.png'),
      encodePng(adaptive, drawIcon(adaptive, { foreground: true }))
    );
    console.log(`wrote android ${dir} (${legacy}px legacy, ${adaptive}px foreground)`);
  }

  // The layer under the foreground — the brand green, not Capacitor's white.
  const bgColor = `#${GREEN.map((c) => c.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  writeFileSync(
    join(ANDROID_RES, 'values', 'ic_launcher_background.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${bgColor}</color>\n</resources>\n`
  );
  console.log(`wrote android ic_launcher_background ${bgColor}`);
} else {
  console.log('android/ not present — skipped launcher icons (run `npx cap add android` first)');
}
