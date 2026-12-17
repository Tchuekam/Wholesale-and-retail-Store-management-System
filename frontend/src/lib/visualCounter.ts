/**
 * MAGIDA ON-DEVICE VISUAL COUNTER ENGINE
 *
 * Provides zero-dependency, offline-capable camera frame capture, native
 * BarcodeDetector identification, foreground connected-component object counting,
 * color/aspect visual grouping, and catalog/category matching.
 *
 * Automatically paired with Cloud Multimodal Vision (/api/vision/analyze) when
 * online with AI keys configured, and seamlessly takes over when offline.
 */

import jsQR from 'jsqr';

export interface VisionBBox {
  x: number; // normalized 0..1
  y: number;
  w: number;
  h: number;
}

export interface VisionPin {
  id: string;
  x: number; // normalized 0..1
  y: number;
}

export interface VisualCatalogProduct {
  id: number;
  name: string;
  sku?: string | null;
  barcode?: string | null;
  category_id?: number | null;
  category_name?: string | null;
  price: number;
  cost: number;
  stock_quantity: number;
  unit: string;
  image_url?: string | null;
}

export interface VisualCategory {
  id: number;
  name: string;
}

export interface VisualDetectionItem {
  detection_id: string;
  label: string;
  count: number;
  confidence: number;
  unit: string;
  matched_product_id: number | null;
  matched_product_name: string | null;
  current_stock: number | null;
  price: number;
  cost: number;
  category_id: number | null;
  category_name: string;
  barcode?: string | null;
  bbox: VisionBBox | null;
  pins: VisionPin[];
  thumbnail_url?: string | null;
  notes?: string | null;
  source: 'cloud_ai' | 'visual_memory' | 'neural_ai' | 'barcode' | 'local_cv' | 'manual';
  create_if_new?: boolean;
  color_hex?: string;
  embedding?: number[] | null;
  similarity?: number | null;
}

export interface DetectedBarcodeHit {
  code: string;
  format: string;
  bbox: VisionBBox | null;
}

export interface CapturedFrame {
  dataUrl: string;
  base64: string;
  width: number;
  height: number;
  canvas: HTMLCanvasElement;
}

const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];

/**
 * Universal Barcode + QR detector:
 * Uses hardware BarcodeDetector when supported (Android Chrome / Desktop Chrome / Edge)
 * AND automatically supplements with jsQR so QR codes decode reliably on iOS Safari & Firefox!
 */
export async function detectBarcodesInCanvas(canvas: HTMLCanvasElement): Promise<DetectedBarcodeHit[]> {
  const hits: DetectedBarcodeHit[] = [];
  const seen = new Set<string>();

  if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
    try {
      // @ts-expect-error BarcodeDetector is Chromium/Android native
      const detector = new window.BarcodeDetector({ formats: BARCODE_FORMATS });
      const found = await detector.detect(canvas);
      for (const hit of found || []) {
        const raw = String(hit.rawValue || '').trim();
        if (!raw) continue;
        const bb = hit.boundingBox;
        const normBox: VisionBBox | null =
          bb && canvas.width > 0 && canvas.height > 0
            ? {
                x: Math.max(0, Math.min(1, bb.x / canvas.width)),
                y: Math.max(0, Math.min(1, bb.y / canvas.height)),
                w: Math.max(0.04, Math.min(1, bb.width / canvas.width)),
                h: Math.max(0.04, Math.min(1, bb.height / canvas.height)),
              }
            : null;
        seen.add(raw.toLowerCase());
        hits.push({ code: raw, format: String(hit.format || 'barcode'), bbox: normBox });
      }
    } catch {
      // Fall through cleanly to jsQR
    }
  }

  // Universal jsQR pass (works on every browser including iOS Safari & Firefox)
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx && canvas.width > 0 && canvas.height > 0) {
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const qr = jsQR(imgData.data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
      const raw = qr?.data?.trim();
      if (raw && !seen.has(raw.toLowerCase())) {
        const loc = qr?.location;
        let bbox: VisionBBox | null = null;
        if (loc) {
          const xs = [loc.topLeftCorner.x, loc.topRightCorner.x, loc.bottomLeftCorner.x, loc.bottomRightCorner.x];
          const ys = [loc.topLeftCorner.y, loc.topRightCorner.y, loc.bottomLeftCorner.y, loc.bottomRightCorner.y];
          const minX = Math.max(0, Math.min(...xs) / canvas.width);
          const minY = Math.max(0, Math.min(...ys) / canvas.height);
          const maxX = Math.min(1, Math.max(...xs) / canvas.width);
          const maxY = Math.min(1, Math.max(...ys) / canvas.height);
          bbox = {
            x: minX,
            y: minY,
            w: Math.max(0.04, maxX - minX),
            h: Math.max(0.04, maxY - minY),
          };
        }
        hits.push({ code: raw, format: 'qr_code', bbox });
      }
    }
  } catch {
    // ignore jsQR read error
  }

  return hits;
}

/** Capture a video or image element into a size-capped JPEG canvas + base64 payload. */
export function captureFrameAsJpeg(
  source: HTMLVideoElement | HTMLImageElement,
  maxDim = 960,
  quality = 0.82
): CapturedFrame {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  const safeW = Math.max(1, srcW || 640);
  const safeH = Math.max(1, srcH || 480);

  const scale = Math.min(1, maxDim / Math.max(safeW, safeH));
  const width = Math.max(1, Math.round(safeW * scale));
  const height = Math.max(1, Math.round(safeH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.drawImage(source, 0, 0, width, height);

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
  return { dataUrl, base64, width, height, canvas };
}

/** Crop a compact square JPEG thumbnail around a normalized bounding box for new catalog products. */
export function cropThumbnail(canvas: HTMLCanvasElement, bbox: VisionBBox | null, outSize = 180): string | null {
  try {
    const sx = bbox ? Math.max(0, Math.floor(bbox.x * canvas.width)) : 0;
    const sy = bbox ? Math.max(0, Math.floor(bbox.y * canvas.height)) : 0;
    const sw = bbox ? Math.max(16, Math.min(canvas.width - sx, Math.ceil(bbox.w * canvas.width))) : canvas.width;
    const sh = bbox ? Math.max(16, Math.min(canvas.height - sy, Math.ceil(bbox.h * canvas.height))) : canvas.height;

    const thumb = document.createElement('canvas');
    thumb.width = outSize;
    thumb.height = outSize;
    const ctx = thumb.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#f5f5f4';
    ctx.fillRect(0, 0, outSize, outSize);

    const aspect = sw / sh;
    let dw = outSize;
    let dh = outSize;
    let dx = 0;
    let dy = 0;
    if (aspect > 1) {
      dh = Math.round(outSize / aspect);
      dy = Math.round((outSize - dh) / 2);
    } else {
      dw = Math.round(outSize * aspect);
      dx = Math.round((outSize - dw) / 2);
    }
    ctx.drawImage(canvas, sx, sy, sw, sh, dx, dy, dw, dh);
    return thumb.toDataURL('image/jpeg', 0.78);
  } catch {
    return null;
  }
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return [h, s, max];
}

function rgbToHex(r: number, g: number, b: number): string {
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function describeColor(r: number, g: number, b: number): { colorName: string; suggestedCategory: string } {
  const [h, s, v] = rgbToHsv(r, g, b);
  if (v < 0.22) return { colorName: 'Dark Pack', suggestedCategory: 'Beverages' };
  if (s < 0.16 && v > 0.72) return { colorName: 'White / Dairy Pack', suggestedCategory: 'Dairy & Bakery' };
  if (s < 0.18) return { colorName: 'Neutral Item', suggestedCategory: 'Groceries' };
  if (h < 20 || h >= 340) return { colorName: 'Red Label Item', suggestedCategory: 'Beverages' };
  if (h < 50) return { colorName: 'Orange / Gold Pack', suggestedCategory: 'Snacks' };
  if (h < 78) return { colorName: 'Yellow Pack', suggestedCategory: 'Groceries' };
  if (h < 165) return { colorName: 'Green Pack', suggestedCategory: 'Fresh & Produce' };
  if (h < 255) return { colorName: 'Blue Pack', suggestedCategory: 'Hygiene & Household' };
  return { colorName: 'Purple / Pink Pack', suggestedCategory: 'Personal Care' };
}

function resolveCategoryByHint(hint: string, categories: VisualCategory[]): { id: number | null; name: string } {
  const norm = hint.toLowerCase();
  const tokens = norm.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  for (const cat of categories) {
    const cn = cat.name.toLowerCase();
    if (cn === norm || tokens.some((tok) => cn.includes(tok))) {
      return { id: cat.id, name: cat.name };
    }
  }
  return categories[0] ? { id: categories[0].id, name: categories[0].name } : { id: null, name: hint };
}

interface RawRegion {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
  avgR: number;
  avgG: number;
  avgB: number;
  aspect: number;
}

/**
 * Real on-device computer vision object counter:
 * 1. Runs hardware BarcodeDetector (if available) to identify exact SKUs.
 * 2. Segments distinct shelf/counter product objects via adaptive border-background
 *    subtraction + Sobel edge strength + 4-neighbor BFS connected components.
 * 3. Clusters visually similar items into grouped product counts with bounding boxes & pins.
 */
export async function analyzeFrameLocally(
  canvas: HTMLCanvasElement,
  catalog: VisualCatalogProduct[],
  categories: VisualCategory[]
): Promise<{ items: VisualDetectionItem[]; total_count: number; scene_summary: string }> {
  const detections: VisualDetectionItem[] = [];
  const usedBarcodes = new Set<string>();

  // 1. Hardware Barcode + jsQR detection on the captured frame
  const detectedCodes = await detectBarcodesInCanvas(canvas);
  if (detectedCodes.length > 0) {
    const codeCounts = new Map<string, { count: number; boxes: VisionBBox[]; pins: VisionPin[] }>();
    for (const hit of detectedCodes) {
      const entry = codeCounts.get(hit.code) || { count: 0, boxes: [], pins: [] };
      entry.count += 1;
      if (hit.bbox) {
        entry.boxes.push(hit.bbox);
        entry.pins.push({
          id: `pin-bc-${hit.code}-${entry.count}`,
          x: hit.bbox.x + hit.bbox.w / 2,
          y: hit.bbox.y + hit.bbox.h / 2,
        });
      }
      codeCounts.set(hit.code, entry);
    }

    let idx = 0;
    for (const [code, info] of codeCounts.entries()) {
      usedBarcodes.add(code.toLowerCase());
      const prod = catalog.find(
        (p) =>
          (p.barcode && p.barcode.trim().toLowerCase() === code.toLowerCase()) ||
          (p.sku && p.sku.trim().toLowerCase() === code.toLowerCase())
      );
      const primaryBox = info.boxes[0] || null;
      detections.push({
        detection_id: `bc-${Date.now()}-${idx++}`,
        label: prod ? prod.name : `Barcode ${code}`,
        count: info.count,
        confidence: prod ? 0.99 : 0.9,
        unit: prod?.unit || 'pcs',
        matched_product_id: prod ? prod.id : null,
        matched_product_name: prod ? prod.name : null,
        current_stock: prod ? Number(prod.stock_quantity) : null,
        price: prod ? Number(prod.price) : 0,
        cost: prod ? Number(prod.cost) : 0,
        category_id: prod?.category_id ?? null,
        category_name: prod?.category_name || categories[0]?.name || 'General',
        barcode: code,
        bbox: primaryBox,
        pins: info.pins,
        thumbnail_url: prod?.image_url || cropThumbnail(canvas, primaryBox),
        notes: prod ? 'Recognized via barcode' : 'Unregistered barcode — ready to add to catalog',
        source: 'barcode',
        create_if_new: !prod,
      });
    }
  }

  // 2. Foreground visual object segmentation & grouping on downsampled buffer
  const W = 128;
  const H = Math.max(72, Math.round((canvas.height / Math.max(1, canvas.width)) * W));
  const work = document.createElement('canvas');
  work.width = W;
  work.height = H;
  const ctx = work.getContext('2d', { willReadFrequently: true });

  if (ctx) {
    ctx.drawImage(canvas, 0, 0, W, H);
    const { data } = ctx.getImageData(0, 0, W, H);

    // Estimate background color from outer border strip (top, bottom, left, right 4px)
    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    let bgSamples = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (x < 4 || x >= W - 4 || y < 4 || y >= H - 4) {
          const i = (y * W + x) * 4;
          bgR += data[i];
          bgG += data[i + 1];
          bgB += data[i + 2];
          bgSamples++;
        }
      }
    }
    bgR /= Math.max(1, bgSamples);
    bgG /= Math.max(1, bgSamples);
    bgB /= Math.max(1, bgSamples);

    // Compute per-pixel foreground score (color contrast from background + local edge gradient)
    const lum = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) {
      lum[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    }

    const score = new Float32Array(W * H);
    let scoreSum = 0;
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const idx = y * W + x;
        const p = idx * 4;
        const colorDist = Math.sqrt(
          (data[p] - bgR) ** 2 + (data[p + 1] - bgG) ** 2 + (data[p + 2] - bgB) ** 2
        );
        const gx = Math.abs(lum[idx + 1] - lum[idx - 1]);
        const gy = Math.abs(lum[idx + W] - lum[idx - W]);
        const edge = gx + gy;
        const s = colorDist * 0.72 + edge * 0.9;
        score[idx] = s;
        scoreSum += s;
      }
    }

    const avgScore = scoreSum / Math.max(1, (W - 2) * (H - 2));
    const threshold = Math.max(36, avgScore * 1.25);

    const mask = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
      if (score[i] >= threshold) mask[i] = 1;
    }

    // Connected-component labeling (4-neighbor BFS)
    const visited = new Uint8Array(W * H);
    const regions: RawRegion[] = [];
    const totalPixels = W * H;
    const minArea = Math.max(18, Math.round(totalPixels * 0.006));
    const maxArea = Math.round(totalPixels * 0.68);
    const queue = new Int32Array(W * H);

    for (let y = 2; y < H - 2; y++) {
      for (let x = 2; x < W - 2; x++) {
        const start = y * W + x;
        if (!mask[start] || visited[start]) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;

        let minX = x;
        let maxX = x;
        let minY = y;
        let maxY = y;
        let area = 0;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;

        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % W;
          const cy = (cur - cx) / W;
          area++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          const p = cur * 4;
          sumR += data[p];
          sumG += data[p + 1];
          sumB += data[p + 2];

          // 4-neighbors
          if (cx + 1 < W - 1 && mask[cur + 1] && !visited[cur + 1]) {
            visited[cur + 1] = 1;
            queue[tail++] = cur + 1;
          }
          if (cx - 1 > 0 && mask[cur - 1] && !visited[cur - 1]) {
            visited[cur - 1] = 1;
            queue[tail++] = cur - 1;
          }
          if (cy + 1 < H - 1 && mask[cur + W] && !visited[cur + W]) {
            visited[cur + W] = 1;
            queue[tail++] = cur + W;
          }
          if (cy - 1 > 0 && mask[cur - W] && !visited[cur - W]) {
            visited[cur - W] = 1;
            queue[tail++] = cur - W;
          }
        }

        if (area >= minArea && area <= maxArea) {
          const bw = Math.max(1, maxX - minX + 1);
          const bh = Math.max(1, maxY - minY + 1);
          regions.push({
            minX,
            minY,
            maxX,
            maxY,
            area,
            avgR: sumR / area,
            avgG: sumG / area,
            avgB: sumB / area,
            aspect: bw / bh,
          });
        }
      }
    }

    // Keep top 24 most prominent regions & skip any already covered by barcode hits
    regions.sort((a, b) => b.area - a.area);
    const filteredRegions = regions.slice(0, 24).filter((reg) => {
      const cx = (reg.minX + reg.maxX) / (2 * W);
      const cy = (reg.minY + reg.maxY) / (2 * H);
      for (const d of detections) {
        if (d.bbox && cx >= d.bbox.x && cx <= d.bbox.x + d.bbox.w && cy >= d.bbox.y && cy <= d.bbox.y + d.bbox.h) {
          return false;
        }
      }
      return true;
    });

    // Cluster visually similar objects (color + size/shape) into SKU groups
    const groups: {
      regions: RawRegion[];
      avgR: number;
      avgG: number;
      avgB: number;
      avgAspect: number;
    }[] = [];

    for (const reg of filteredRegions) {
      let placed = false;
      for (const g of groups) {
        const colorDist = Math.sqrt(
          (reg.avgR - g.avgR) ** 2 + (reg.avgG - g.avgG) ** 2 + (reg.avgB - g.avgB) ** 2
        );
        const aspectRatio = Math.min(reg.aspect, g.avgAspect) / Math.max(reg.aspect, g.avgAspect);
        if (colorDist < 58 && aspectRatio > 0.55) {
          const n = g.regions.length;
          g.avgR = (g.avgR * n + reg.avgR) / (n + 1);
          g.avgG = (g.avgG * n + reg.avgG) / (n + 1);
          g.avgB = (g.avgB * n + reg.avgB) / (n + 1);
          g.avgAspect = (g.avgAspect * n + reg.aspect) / (n + 1);
          g.regions.push(reg);
          placed = true;
          break;
        }
      }
      if (!placed) {
        groups.push({
          regions: [reg],
          avgR: reg.avgR,
          avgG: reg.avgG,
          avgB: reg.avgB,
          avgAspect: reg.aspect,
        });
      }
    }

    groups.slice(0, 8).forEach((g, idx) => {
      let minX = W;
      let minY = H;
      let maxX = 0;
      let maxY = 0;
      const pins: VisionPin[] = g.regions.map((r, rIdx) => {
        if (r.minX < minX) minX = r.minX;
        if (r.minY < minY) minY = r.minY;
        if (r.maxX > maxX) maxX = r.maxX;
        if (r.maxY > maxY) maxY = r.maxY;
        return {
          id: `pin-cv-${idx}-${rIdx}-${Date.now()}`,
          x: (r.minX + r.maxX) / (2 * W),
          y: (r.minY + r.maxY) / (2 * H),
        };
      });

      const bbox: VisionBBox = {
        x: Math.max(0, minX / W),
        y: Math.max(0, minY / H),
        w: Math.max(0.05, Math.min(1, (maxX - minX + 1) / W)),
        h: Math.max(0.05, Math.min(1, (maxY - minY + 1) / H)),
      };

      const { colorName, suggestedCategory } = describeColor(g.avgR, g.avgG, g.avgB);
      const resolvedCat = resolveCategoryByHint(suggestedCategory, categories);

      detections.push({
        detection_id: `cv-${Date.now()}-${idx}`,
        label: `${colorName} #${idx + 1}`,
        count: g.regions.length,
        confidence: g.regions.length >= 2 ? 0.72 : 0.62,
        unit: 'pcs',
        matched_product_id: null,
        matched_product_name: null,
        current_stock: null,
        price: 0,
        cost: 0,
        category_id: resolvedCat.id,
        category_name: resolvedCat.name,
        bbox,
        pins,
        thumbnail_url: cropThumbnail(canvas, bbox),
        notes: 'On-device visual cluster — tap to link to catalog or tap photo to refine count',
        source: 'local_cv',
        color_hex: rgbToHex(g.avgR, g.avgG, g.avgB),
      });
    });
  }

  const totalCount = detections.reduce((sum, d) => sum + d.count, 0);
  const summary =
    detections.length > 0
      ? `Detected ${totalCount} item(s) across ${detections.length} group(s) on-device.`
      : 'No distinct objects isolated automatically — tap directly on the image to place count pins.';

  return { items: detections, total_count: totalCount, scene_summary: summary };
}
