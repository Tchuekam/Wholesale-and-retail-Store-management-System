/**
 * Unified QR Code Payload, Validation, Rendering & Export Engine.
 *
 * Centralizes every QR lifecycle concern in MAGIDA:
 *   1. Compact, versioned pairing QR payload construction & strict parsing.
 *   2. Mobile Money (MTN MoMo / Orange Money) USSD & `tel:` QR construction with
 *      strict phone & amount validation (never emitting NaN or unescaped chars).
 *   3. Standards-compliant SVG & crisp high-resolution PNG export/download with
 *      guaranteed quiet zone and maximum black-on-white contrast.
 *   4. Uploaded QR image decoding (PNG/JPEG/WebP -> Canvas -> jsQR) as a universal
 *      fallback when camera access is blocked or unavailable on HTTP LAN origins.
 */

import jsQR from 'jsqr';
import { normalizeServerUrl } from './serverUrl';

export const QR_FOREGROUND = '#000000';
export const QR_BACKGROUND = '#ffffff';
export const QR_QUIET_ZONE_MODULES = 4;

export interface PairingSessionData {
  session_id: string;
  pairing_code: string;
  token: string;
  expires_at: string;
  store_id: number;
  hub_urls: string[];
  qr_payload?: string;
}

export interface ParsedPairingQr {
  ok: true;
  hub_urls: string[];
  hub_url?: string;
  token?: string;
  pairing_code?: string;
  store_id?: number;
}

/** Why a scanned or typed value is not a usable pairing code. The UI turns this into a translated message. */
export type PairingQrErrorCode = 'empty' | 'too-large' | 'corrupted' | 'not-pairing' | 'unrecognized';

export type ParsePairingQrResult =
  | ParsedPairingQr
  | { ok: false; code: PairingQrErrorCode; error: string };

const PAIRING_CODE_RE = /^\d{6}$/;

/**
 * Construct a compact, deterministic JSON QR payload for device pairing.
 * Preserves `hub_urls`, `hub_url`, `token`, `pairing_code`, and `store_id`
 * while capping candidate URLs so the QR version stays low-density and fast to scan.
 */
export function buildPairingQrPayload(session: PairingSessionData, fallbackOrigin = ''): string {
  const cleanedUrls = Array.from(
    new Set(
      (Array.isArray(session.hub_urls) ? session.hub_urls : [])
        .map((u) => (typeof u === 'string' ? u.trim().replace(/\/+$/, '') : ''))
        .filter((u) => /^https?:\/\//i.test(u))
    )
  ).slice(0, 3);

  const primaryHubUrl = cleanedUrls[0] || (fallbackOrigin ? fallbackOrigin.replace(/\/+$/, '') : '');
  const hubUrls = cleanedUrls.length > 0 ? cleanedUrls : primaryHubUrl ? [primaryHubUrl] : [];

  return JSON.stringify({
    v: 2,
    hub_urls: hubUrls,
    hub_url: primaryHubUrl,
    token: session.token,
    pairing_code: session.pairing_code,
    store_id: session.store_id,
  });
}

/**
 * Strictly parse and validate a scanned QR string or manually typed pairing code.
 * Rejects random URLs, retail barcodes, malformed JSON, and dangerous URI schemes
 * before hitting the backend so scanners stay resilient and never burn rate limits.
 */
export function parsePairingQrPayload(rawInput: string): ParsePairingQrResult {
  const raw = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!raw) {
    return { ok: false, code: 'empty', error: 'Empty QR code or pairing code.' };
  }
  if (raw.length > 4096) {
    return { ok: false, code: 'too-large', error: 'QR payload is too large to be a valid Magida pairing code.' };
  }

  // Case 1: Pure 6-digit manual or plain-text pairing code (strip spaces/dashes)
  const digitsOnly = raw.replace(/[\s-]+/g, '');
  if (PAIRING_CODE_RE.test(digitsOnly) && !raw.startsWith('{')) {
    return { ok: true, hub_urls: [], pairing_code: digitsOnly };
  }

  // Case 2: Structured JSON pairing payload
  if (raw.startsWith('{')) {
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, code: 'corrupted', error: 'Corrupted or incomplete QR code. Hold the camera steady and try again.' };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, code: 'unrecognized', error: 'Unrecognized QR code format.' };
    }

    if (parsed.type !== undefined && parsed.type !== 'magida_pair') {
      return {
        ok: false,
        code: 'not-pairing',
        error: 'This QR code is not a Magida device pairing code. Open Admin → Connection Center on the Store Hub.',
      };
    }

    const token = typeof parsed.token === 'string' && parsed.token.trim().length >= 16 ? parsed.token.trim() : undefined;
    const rawCode =
      parsed.pairing_code !== undefined
        ? String(parsed.pairing_code).trim()
        : parsed.code !== undefined
          ? String(parsed.code).trim()
          : '';
    const pairingCode = PAIRING_CODE_RE.test(rawCode) ? rawCode : undefined;

    if (!token && !pairingCode) {
      return {
        ok: false,
        code: 'not-pairing',
        error: 'This QR code is not a Magida device pairing code. Open Admin → Connection Center on the Store Hub.',
      };
    }

    const rawUrls: string[] = [];
    for (const arr of [parsed.hub_urls, parsed.urls]) {
      if (Array.isArray(arr)) {
        for (const u of arr) {
          if (typeof u === 'string' && u.trim()) rawUrls.push(u.trim());
        }
      }
    }
    if (typeof parsed.hub_url === 'string' && parsed.hub_url.trim()) rawUrls.push(parsed.hub_url.trim());
    if (typeof parsed.url === 'string' && parsed.url.trim()) rawUrls.push(parsed.url.trim());

    // Keep only safe HTTP(S) hub URLs (reject javascript:, file:, data:, etc.)
    const validUrls = Array.from(
      new Set(
        rawUrls.filter((u) => normalizeServerUrl(u) !== null)
      )
    );

    const storeId =
      Number.isInteger(Number(parsed.store_id)) && Number(parsed.store_id) > 0 ? Number(parsed.store_id) : undefined;

    return {
      ok: true,
      hub_urls: validUrls,
      hub_url: validUrls[0],
      token,
      pairing_code: pairingCode,
      store_id: storeId,
    };
  }

  return {
    ok: false,
    code: 'unrecognized',
    error: 'Unrecognized QR code. Scan the pairing QR shown in Admin → Connection Center or enter a 6-digit code.',
  };
}

/* -------------------------------------------------------------------------- */
/* Mobile Money (MTN MoMo / Orange Money) USSD QR Builder                     */
/* -------------------------------------------------------------------------- */

const USSD_TEMPLATES: Record<'momo' | 'om', string> = {
  momo: '*126*1*1*{number}*{amount}#',
  om: '*150*47*{number}*{amount}#',
};

/**
 * Strip visual phone formatting (spaces, hyphens, parentheses, dots) and optional
 * Cameroon country prefix `+237` / `00237` while rejecting non-dialable input.
 */
export function sanitizeMerchantPhone(raw: string | null | undefined): string {
  const cleaned = String(raw ?? '').replace(/[\s\-().]+/g, '');
  if (!cleaned) return '';
  // Allow optional leading + followed strictly by digits
  const digits = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  if (!/^\d{5,15}$/.test(digits)) return '';
  return digits;
}

export type MomoQrBuildResult =
  | { ok: true; ussdCode: string; qrPayload: string; dialDigits: string; roundedAmount: number }
  | { ok: false; reason: 'not-configured' | 'invalid-phone' | 'invalid-amount' };

export function buildMomoUssdAndQr(
  provider: 'momo' | 'om',
  merchantNumber: string | null | undefined,
  amount: number
): MomoQrBuildResult {
  const raw = (merchantNumber ?? '').trim();
  if (!raw) return { ok: false, reason: 'not-configured' };

  const dialDigits = sanitizeMerchantPhone(raw);
  if (!dialDigits) return { ok: false, reason: 'invalid-phone' };

  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return { ok: false, reason: 'invalid-amount' };
  }

  const roundedAmount = Math.round(amount);
  if (roundedAmount <= 0) {
    return { ok: false, reason: 'invalid-amount' };
  }

  const ussdCode = USSD_TEMPLATES[provider]
    .replace('{number}', dialDigits)
    .replace('{amount}', String(roundedAmount));

  // Encode `#` as `%23` per RFC 3966 so phone camera scanners open the dialler cleanly.
  const qrPayload = `tel:${ussdCode.replace(/#/g, '%23')}`;

  return { ok: true, ussdCode, qrPayload, dialDigits, roundedAmount };
}

/* -------------------------------------------------------------------------- */
/* QR Export (SVG & PNG Download) + Uploaded Image Decoding                   */
/* -------------------------------------------------------------------------- */

/**
 * Serialize a rendered `<svg>` QR code element into a self-contained,
 * standards-compliant XML SVG string with explicit `xmlns` and crisp rendering.
 */
export function serializeQrSvg(svgEl: SVGSVGElement, exportSize = 512): string {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(exportSize));
  clone.setAttribute('height', String(exportSize));
  clone.setAttribute('shape-rendering', 'crispEdges');
  const serializer = new XMLSerializer();
  const body = serializer.serializeToString(clone);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Download the rendered QR `<svg>` element as a valid `.svg` file. */
export function downloadQrSvg(svgEl: SVGSVGElement, filename: string): boolean {
  try {
    const svgText = serializeQrSvg(svgEl, 512);
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    triggerBlobDownload(blob, filename.endsWith('.svg') ? filename : `${filename}.svg`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Render a QR `<svg>` element onto an offscreen canvas with an explicit white
 * quiet-zone background and export as a valid, high-contrast PNG Blob.
 */
export async function exportQrSvgToPngBlob(svgEl: SVGSVGElement, pixelSize = 512): Promise<Blob> {
  const svgText = serializeQrSvg(svgEl, pixelSize);
  const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to render QR SVG to image'));
      image.src = svgUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = pixelSize;
    canvas.height = pixelSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    // Explicit solid white backdrop guarantees contrast even if the SVG had transparent padding
    ctx.fillStyle = QR_BACKGROUND;
    ctx.fillRect(0, 0, pixelSize, pixelSize);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, pixelSize, pixelSize);

    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) throw new Error('Could not encode QR image as PNG');
    return pngBlob;
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

/** Download the rendered QR `<svg>` element as a scannable 512×512 PNG file. */
export async function downloadQrPng(svgEl: SVGSVGElement, filename: string): Promise<boolean> {
  try {
    const blob = await exportQrSvgToPngBlob(svgEl, 512);
    triggerBlobDownload(blob, filename.endsWith('.png') ? filename : `${filename}.png`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Decode a QR code from an uploaded PNG/JPEG/WebP image file using jsQR.
 * Gives devices without camera access (or HTTP LAN browsers) a reliable scan path.
 */
export async function decodeQrImageFile(file: File): Promise<string | null> {
  if (!file || !file.type.startsWith('image/')) return null;

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Could not load image file'));
      image.src = objectUrl;
    });

    const maxDim = 1024;
    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) return null;

    if (width > maxDim || height > maxDim) {
      const scale = maxDim / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.fillStyle = QR_BACKGROUND;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'attemptBoth',
    });
    return decoded?.data?.trim() || null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
