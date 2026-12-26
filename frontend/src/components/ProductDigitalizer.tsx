import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Sparkles,
  Loader2,
  SwitchCamera,
  Zap,
  ZapOff,
  Upload,
  Check,
  X,
  RotateCcw,
  Plus,
  Layers,
  ScanBarcode,
  Brain,
  ShoppingCart,
  Tag,
  PackageCheck,
  Trash2,
  ChevronDown,
  ChevronUp,
  Gauge,
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../lib/api';
import { db } from '../db/dexie';
import {
  getOfflineProducts,
  getOfflineCategories,
  saveOfflineProduct,
  adjustOfflineStock,
} from '../lib/offlineData';
import {
  captureFrameAsJpeg,
  cropThumbnail,
  detectBarcodesInCanvas,
  analyzeFrameLocally,
  type VisionBBox,
  type VisualCatalogProduct,
  type VisualCategory,
} from '../lib/visualCounter';
import {
  neuralVision,
  extractCropCanvas,
  matchVisualMemory,
  resolveStoreCategory,
  type VisualSignatureEntry,
} from '../lib/neuralVision';
import { useToast } from './ui/Toast';
import { useI18n, useT } from '../lib/i18n';
import { formatMoney } from '../lib/format';

export interface DigitizedDraft {
  id: string;
  action: 'create_new' | 'update_existing';
  existing_product_id: number | null;
  existing_product_summary?: {
    id: number;
    name: string;
    price: number;
    cost: number;
    stock_quantity: number;
    unit: string;
  } | null;
  name: string;
  brand: string;
  size_label: string;
  unit: string;
  packaging_type: 'retail_unit' | 'multi_pack' | 'wholesale_carton' | 'bulk';
  units_per_pack: number;
  category_id: number | null;
  category_name: string;
  barcode: string;
  sku: string;
  description: string;
  price: string;
  cost: string;
  min_price: string;
  wholesale_price: string;
  stock_quantity: string;
  low_stock_threshold: string;
  image_url: string | null;
  embedding: number[] | null;
  learn_visual_memory: boolean;
  confidence: number;
  visible_price_tag: number | null;
  provider_label: string;
  elapsed_ms: number;
  tags: string[];
  notes: string | null;
}

export interface ProductDigitalizerProps {
  /** Render inline inside VisualCounter instead of as a full-screen overlay modal */
  embedded?: boolean;
  /** When launched from POS till, show primary "Save & Add to Cart" button */
  fromPos?: boolean;
  onClose?: () => void;
  onSaved?: (savedProducts: any[], intent: 'saved' | 'add_to_cart') => void;
}

const UNIT_OPTIONS = ['pcs', 'btl', 'can', 'pack', 'sachet', 'box', 'carton', 'jar', 'kg', 'g', 'L', 'pair'];

function roundCleanPrice(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val < 100) return Math.ceil(val / 5) * 5;
  if (val < 1000) return Math.ceil(val / 25) * 25;
  return Math.ceil(val / 50) * 50;
}

export function ProductDigitalizer({ embedded = false, fromPos = false, onClose, onSaved }: ProductDigitalizerProps) {
  const t = useT();
  const { language } = useI18n();
  const toast = useToast();

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  const cameraReqIdRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const motionCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevLumaRef = useRef<Uint8Array | null>(null);
  const steadyTicksRef = useRef<number>(0);
  const motionSeenRef = useRef<boolean>(false);
  const barcodeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [products, setProducts] = useState<VisualCatalogProduct[]>([]);
  const [categories, setCategories] = useState<VisualCategory[]>([]);
  const [signatures, setSignatures] = useState<VisualSignatureEntry[]>([]);
  const [cloudReady, setCloudReady] = useState<boolean>(false);

  const [cameraPhase, setCameraPhase] = useState<'starting' | 'live' | 'review' | 'denied' | 'unavailable'>('starting');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  // Ultra-fast smart capture states
  const [autoSnap, setAutoSnap] = useState(false);
  const [steadyProgress, setSteadyProgress] = useState(0); // 0..100 for hands-free auto-snap ring
  const [liveBarcode, setLiveBarcode] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [flashBurst, setFlashBurst] = useState(false);

  // Active review draft & rapid-fire batch queue
  const [draft, setDraft] = useState<DigitizedDraft | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customCategoryMode, setCustomCategoryMode] = useState(false);
  const [batchQueue, setBatchQueue] = useState<DigitizedDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [sessionSavedCount, setSessionSavedCount] = useState(0);

  // Load catalog, categories & visual signatures (online -> offline Dexie fallback)
  const loadStoreContext = useCallback(async () => {
    try {
      const [p, c, cap, sigRes] = await Promise.all([
        api.get<VisualCatalogProduct[]>('/products', { timeout: 5000 }),
        api.get<VisualCategory[]>('/products/categories/all', { timeout: 5000 }),
        api.get<{ cloud_ai_ready: boolean }>('/vision/digitizer-status', { timeout: 4000 }).catch(() => ({ cloud_ai_ready: false })),
        fromPos
          ? db.visualSignatures.toArray().then((rows) => ({ signatures: rows })).catch(() => null)
          : api.get<{ signatures: any[] }>('/vision/signatures', { timeout: 5000 }).catch(() => null),
      ]);
      setProducts(Array.isArray(p) ? p : []);
      setCategories(Array.isArray(c) ? c : []);
      setCloudReady(Boolean(cap?.cloud_ai_ready));
      if (sigRes && Array.isArray(sigRes.signatures)) {
        setSignatures(
          sigRes.signatures
            .filter((s) => Array.isArray(s.embedding) && s.embedding.length >= 32)
            .map((s) => ({
              id: String(s.id),
              product_id: Number(s.product_id),
              product_name: s.product_name || null,
              category_id: s.category_id ? Number(s.category_id) : null,
              category_name: s.category_name || null,
              embedding: s.embedding.map(Number),
              thumbnail_url: s.thumbnail_url || null,
              label: s.label || s.product_name || null,
            }))
        );
      }
    } catch {
      const [localP, localC, localSigs] = await Promise.all([
        getOfflineProducts(),
        getOfflineCategories(),
        db.visualSignatures.toArray().catch(() => []),
      ]);
      setProducts(
        localP.map((lp) => ({
          id: lp.id,
          name: lp.name,
          sku: lp.sku,
          barcode: lp.barcode,
          category_id: lp.category_id,
          category_name: lp.category_name,
          price: lp.price,
          cost: lp.cost,
          stock_quantity: lp.stock_quantity,
          unit: lp.unit,
          image_url: lp.image_url,
        }))
      );
      setCategories(localC.map((lc) => ({ id: lc.id, name: lc.name })));
      setSignatures(
        localSigs.map((s) => ({
          id: s.id,
          product_id: s.product_id,
          product_name: s.product_name,
          category_id: s.category_id,
          category_name: s.category_name,
          embedding: s.embedding,
          thumbnail_url: s.thumbnail_url,
          label: s.label,
        }))
      );
    }
  }, [fromPos]);

  useEffect(() => {
    loadStoreContext();
    // Warm up on-device MediaPipe neural models in the background (zero UI blocking)
    neuralVision.init().catch(() => {});
  }, [loadStoreContext]);

  // Camera lifecycle
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cameraReqIdRef.current += 1;
    };
  }, []);

  const stopCamera = useCallback(() => {
    cameraReqIdRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setTorchOn(false);
    setTorchAvailable(false);
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    const reqId = ++cameraReqIdRef.current;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraPhase('unavailable');
      return;
    }
    setCameraPhase('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      if (!mountedRef.current || reqId !== cameraReqIdRef.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const caps = (track?.getCapabilities?.() as any) || {};
      setTorchAvailable(Boolean(caps.torch));

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      if (!mountedRef.current || reqId !== cameraReqIdRef.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        if (streamRef.current === stream) streamRef.current = null;
        return;
      }
      prevLumaRef.current = null;
      steadyTicksRef.current = 0;
      motionSeenRef.current = false;
      setSteadyProgress(0);
      setCameraPhase('live');
    } catch (err: any) {
      if (!mountedRef.current || reqId !== cameraReqIdRef.current) return;
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
        setCameraPhase('denied');
      } else {
        setCameraPhase('unavailable');
      }
    }
  }, [facingMode, stopCamera]);

  const isReviewing = cameraPhase === 'review';
  useEffect(() => {
    if (isReviewing) {
      stopCamera();
      return;
    }
    startCamera();
    return () => {
      stopCamera();
    };
  }, [facingMode, isReviewing, startCamera, stopCamera]);

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track) return;
    try {
      const next = !torchOn;
      await (track as any).applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch {
      // ignore unsupported torch
    }
  }

  /**
   * Core Ultra-Fast Digitization Pipeline:
   * Runs BarcodeDetector + MediaPipe Embedding + Visual Memory + Cloud AI Vision in parallel
   * with graceful instant offline neural fallback.
   */
  const digitizeCanvas = useCallback(
    async (canvas: HTMLCanvasElement, base64: string) => {
      const t0 = performance.now();
      setCapturing(true);
      setFlashBurst(true);
      setTimeout(() => setFlashBurst(false), 180);
      if (navigator.vibrate) {
        try {
          navigator.vibrate(25);
        } catch {
          // ignore
        }
      }

      try {
        // 1. Instant local barcode scan + MediaPipe 1024-dim visual embedding in parallel
        const centerBox: VisionBBox = { x: 0.14, y: 0.12, w: 0.72, h: 0.76 };
        const [barcodeHits] = await Promise.all([detectBarcodesInCanvas(canvas)]);
        const detectedBarcode = barcodeHits[0]?.code || liveBarcode || null;
        const embedding = neuralVision.computeEmbedding(canvas, centerBox);
        const memHit = embedding ? matchVisualMemory(embedding, signatures, 0.76) : null;

        // 2. Call fast Cloud AI Digitalizer endpoint (with automatic local fallback)
        let aiResp: any = null;
        try {
          aiResp = await api.post<any>(
            '/vision/digitize',
            {
              image_base64: base64,
              mime_type: 'image/jpeg',
              barcode_hint: detectedBarcode,
              language,
            },
            { timeout: 14000 }
          );
        } catch (err) {
          if (!shouldFallBackOffline(err)) {
            console.warn('[digitalizer] Cloud digitize error, falling back locally:', err);
          }
          aiResp = null;
        }

        const elapsedMs = Math.round(performance.now() - t0);

        // CASE A: Cloud AI succeeded
        if (aiResp && aiResp.mode === 'cloud_ai' && aiResp.product) {
          const p = aiResp.product;
          const existing = aiResp.existing_product || null;
          const thumb = cropThumbnail(canvas, p.bbox || centerBox, 220);

          const nextDraft: DigitizedDraft = {
            id: `dig-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            action: existing ? 'update_existing' : 'create_new',
            existing_product_id: existing ? Number(existing.id) : null,
            existing_product_summary: existing
              ? {
                  id: Number(existing.id),
                  name: existing.name,
                  price: Number(existing.price),
                  cost: Number(existing.cost),
                  stock_quantity: Number(existing.stock_quantity),
                  unit: existing.unit,
                }
              : null,
            name: p.name || existing?.name || '',
            brand: p.brand || '',
            size_label: p.size_label || '',
            unit: p.unit || existing?.unit || 'pcs',
            packaging_type: p.packaging_type || 'retail_unit',
            units_per_pack: Number(p.units_per_pack) || 1,
            category_id: p.category_id ?? existing?.category_id ?? null,
            category_name: p.category_name || existing?.category_name || categories[0]?.name || 'General',
            barcode: p.barcode || detectedBarcode || existing?.barcode || '',
            sku: p.sku || '',
            description: p.description || '',
            price: p.price > 0 ? String(p.price) : '',
            cost: p.cost > 0 ? String(p.cost) : '',
            min_price: existing?.min_price ? String(existing.min_price) : p.price > 0 ? String(p.price) : '',
            wholesale_price: '',
            stock_quantity: String(Math.max(1, Number(p.detected_count) || 1)),
            low_stock_threshold: String(p.low_stock_threshold ?? 5),
            image_url: thumb || existing?.image_url || null,
            embedding,
            learn_visual_memory: Boolean(embedding),
            confidence: Number(p.confidence || 0.9),
            visible_price_tag: p.visible_price_tag ?? null,
            provider_label: aiResp.provider || 'Cloud AI Vision',
            elapsed_ms: elapsedMs,
            tags: Array.isArray(p.tags) ? p.tags : [],
            notes: p.notes || null,
          };

          setCustomCategoryMode(!nextDraft.category_id && Boolean(nextDraft.category_name));
          setDraft(nextDraft);
          setCameraPhase('review');
          return;
        }

        // CASE B: Offline / On-Device Neural Fallback (Barcode + Visual Memory + MediaPipe Classifier)
        const barcodeProd = detectedBarcode
          ? products.find(
              (pr) =>
                (pr.barcode && pr.barcode.trim().toLowerCase() === detectedBarcode.toLowerCase()) ||
                (pr.sku && pr.sku.trim().toLowerCase() === detectedBarcode.toLowerCase())
            )
          : null;
        const memProd = !barcodeProd && memHit ? products.find((pr) => pr.id === memHit.product_id) : null;
        const matched = barcodeProd || memProd || null;

        let inferredName = matched?.name || '';
        let inferredCategory = matched?.category_name || '';
        let inferredUnit = matched?.unit || 'pcs';
        let inferredConf = matched ? (barcodeProd ? 0.99 : memHit?.similarity || 0.85) : 0.65;
        let providerLabel = barcodeProd
          ? 'Barcode Scanner'
          : memProd
          ? `Visual Memory (${Math.round((memHit?.similarity || 0.8) * 100)}%)`
          : 'On-Device Neural Vision';

        if (!matched) {
          const crop = extractCropCanvas(canvas, centerBox, 0.04, 224);
          const cls = neuralVision.classifyCrop(crop);
          if (cls) {
            inferredName = cls.taxonomy.label;
            inferredCategory = cls.taxonomy.category;
            inferredUnit = cls.taxonomy.unit || 'pcs';
            inferredConf = Math.max(0.5, cls.score);
          } else {
            const localRes = await analyzeFrameLocally(canvas, products, categories);
            if (localRes.items[0]) {
              inferredName = localRes.items[0].label;
              inferredCategory = localRes.items[0].category_name;
              inferredUnit = localRes.items[0].unit || 'pcs';
            } else {
              inferredName = detectedBarcode ? `Article ${detectedBarcode}` : '';
              inferredCategory = categories[0]?.name || 'General';
            }
          }
        }

        const catMatch = matched?.category_id
          ? { id: matched.category_id, name: matched.category_name || 'General' }
          : resolveStoreCategory(inferredCategory, categories);

        const thumb = cropThumbnail(canvas, centerBox, 220);

        const fallbackDraft: DigitizedDraft = {
          id: `dig-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          action: matched ? 'update_existing' : 'create_new',
          existing_product_id: matched ? matched.id : null,
          existing_product_summary: matched
            ? {
                id: matched.id,
                name: matched.name,
                price: Number(matched.price),
                cost: Number(matched.cost),
                stock_quantity: Number(matched.stock_quantity),
                unit: matched.unit,
              }
            : null,
          name: inferredName,
          brand: '',
          size_label: '',
          unit: inferredUnit,
          packaging_type: 'retail_unit',
          units_per_pack: 1,
          category_id: catMatch.id,
          category_name: catMatch.name,
          barcode: detectedBarcode || matched?.barcode || '',
          sku: matched?.sku || '',
          description: '',
          price: matched ? String(matched.price) : '',
          cost: matched ? String(matched.cost) : '',
          min_price: matched ? String(matched.price) : '',
          wholesale_price: '',
          stock_quantity: '1',
          low_stock_threshold: '5',
          image_url: thumb || matched?.image_url || null,
          embedding,
          learn_visual_memory: Boolean(embedding),
          confidence: Number(inferredConf.toFixed(2)),
          visible_price_tag: null,
          provider_label: providerLabel,
          elapsed_ms: elapsedMs,
          tags: [],
          notes: cloudReady ? null : t('digitalizer.offlineHint'),
        };

        setCustomCategoryMode(!fallbackDraft.category_id && Boolean(fallbackDraft.category_name));
        setDraft(fallbackDraft);
        setCameraPhase('review');
      } catch (err: any) {
        toast.error(err?.message || 'Capture failed');
      } finally {
        setCapturing(false);
      }
    },
    [categories, cloudReady, language, liveBarcode, products, signatures, t, toast]
  );

  const handleCaptureFromVideo = useCallback(async () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || capturing) return;
    // Compact 768px frame for sub-second upload & crisp OCR
    const frame = captureFrameAsJpeg(video, 768, 0.8);
    await digitizeCanvas(frame.canvas, frame.base64);
  }, [capturing, digitizeCanvas]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Could not read image'));
        img.src = url;
      });
      const frame = captureFrameAsJpeg(img, 768, 0.82);
      await digitizeCanvas(frame.canvas, frame.base64);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to read photo');
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  // Live background Barcode Radar + Hands-Free Auto-Snap stability loop
  useEffect(() => {
    if (cameraPhase !== 'live' || capturing) return;
    let active = true;

    const interval = setInterval(async () => {
      const video = videoRef.current;
      if (!active || !video || video.readyState < 2) return;

      // 1. Live Barcode Radar (every tick on compact canvas)
      try {
        if (!barcodeCanvasRef.current) barcodeCanvasRef.current = document.createElement('canvas');
        const bcCanvas = barcodeCanvasRef.current;
        bcCanvas.width = 480;
        bcCanvas.height = Math.max(240, Math.round((video.videoHeight / Math.max(1, video.videoWidth)) * 480));
        const bctx = bcCanvas.getContext('2d');
        if (bctx) {
          bctx.drawImage(video, 0, 0, bcCanvas.width, bcCanvas.height);
          const hits = await detectBarcodesInCanvas(bcCanvas);
          if (active && hits[0]?.code) {
            setLiveBarcode(hits[0].code);
          }
        }
      } catch {
        // ignore radar errors
      }

      // 2. Optional Hands-Free Auto-Snap stability detector
      if (autoSnap) {
        try {
          if (!motionCanvasRef.current) {
            motionCanvasRef.current = document.createElement('canvas');
            motionCanvasRef.current.width = 48;
            motionCanvasRef.current.height = 36;
          }
          const mCanvas = motionCanvasRef.current;
          const mctx = mCanvas.getContext('2d', { willReadFrequently: true });
          if (mctx) {
            // Sample center reticle region
            const sw = video.videoWidth * 0.6;
            const sh = video.videoHeight * 0.6;
            const sx = video.videoWidth * 0.2;
            const sy = video.videoHeight * 0.2;
            mctx.drawImage(video, sx, sy, sw, sh, 0, 0, 48, 36);
            const data = mctx.getImageData(0, 0, 48, 36).data;
            const luma = new Uint8Array(48 * 36);
            for (let i = 0, j = 0; i < data.length; i += 4, j++) {
              luma[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
            }
            if (prevLumaRef.current) {
              let diff = 0;
              for (let i = 0; i < luma.length; i++) diff += Math.abs(luma[i] - prevLumaRef.current[i]);
              const avgDiff = diff / luma.length;
              if (avgDiff > 11) {
                // Object moved into frame — arm steady counter
                motionSeenRef.current = true;
                steadyTicksRef.current = 0;
                setSteadyProgress(12);
              } else if (motionSeenRef.current && avgDiff < 5.5) {
                steadyTicksRef.current += 1;
                const pct = Math.min(100, steadyTicksRef.current * 34);
                setSteadyProgress(pct);
                if (steadyTicksRef.current >= 3) {
                  motionSeenRef.current = false;
                  steadyTicksRef.current = 0;
                  setSteadyProgress(0);
                  handleCaptureFromVideo();
                }
              }
            }
            prevLumaRef.current = luma;
          }
        } catch {
          // ignore stability errors
        }
      } else {
        setSteadyProgress(0);
      }
    }, 320);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [autoSnap, cameraPhase, capturing, handleCaptureFromVideo]);

  // Spacebar shortcut for rapid desktop shutter
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (cameraPhase === 'live' && e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        handleCaptureFromVideo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cameraPhase, handleCaptureFromVideo]);

  /** Hydrate newly saved products straight into Dexie so POS till reflects them immediately without waiting for sync! */
  async function syncProductsIntoDexie(savedProducts: any[]) {
    try {
      for (const sp of savedProducts) {
        if (!sp || !sp.id) continue;
        if (sp.category_id && sp.category_name) {
          await db.categories.put({ id: Number(sp.category_id), name: String(sp.category_name) });
        }
        await db.products.put({
          id: Number(sp.id),
          local_id: sp.local_id || `srv-${sp.id}`,
          name: sp.name,
          sku: sp.sku ?? null,
          barcode: sp.barcode ?? null,
          category_id: sp.category_id ? Number(sp.category_id) : null,
          category_name: sp.category_name ?? null,
          price: Number(sp.price) || 0,
          min_price: Number(sp.min_price ?? sp.price) || 0,
          cost: Number(sp.cost) || 0,
          stock_quantity: Number(sp.stock_quantity) || 0,
          unit: sp.unit || 'pcs',
          low_stock_threshold: Number(sp.low_stock_threshold ?? 5) || 5,
          supplier: sp.supplier ?? null,
          image_url: sp.image_url ?? null,
          active: sp.active !== false,
          updated_at: sp.updated_at || new Date().toISOString(),
        });
      }
    } catch {
      // non-fatal local cache refresh
    }
  }

  /** Commit one or many drafts atomically (server first -> graceful offline Dexie fallback). */
  async function commitDrafts(items: DigitizedDraft[], intent: 'saved' | 'add_to_cart' = 'saved', returnToCamera = true) {
    const valid = items.filter((d) => d.name.trim().length > 0);
    if (valid.length === 0) {
      toast.error(t('digitalizer.nameRequired'));
      return;
    }

    setSaving(true);
    try {
      let savedProducts: any[] = [];
      let signaturesSaved = 0;

      try {
        const res = await api.post<{
          ok: boolean;
          created: number;
          updated: number;
          signatures_saved: number;
          products: any[];
        }>(
          '/vision/digitize/commit',
          {
            items: valid.map((d) => ({
              action: d.action,
              existing_product_id: d.existing_product_id,
              name: d.name.trim(),
              brand: d.brand.trim() || null,
              size_label: d.size_label.trim() || null,
              unit: d.unit.trim() || 'pcs',
              units_per_pack: d.units_per_pack || 1,
              category_id: d.category_id,
              category_name: d.category_name.trim() || 'General',
              barcode: d.barcode.trim() || null,
              sku: d.sku.trim() || null,
              description: d.description.trim() || null,
              price: Math.max(0, Number(d.price) || 0),
              cost: Math.max(0, Number(d.cost) || 0),
              min_price: d.min_price.trim() !== '' ? Math.max(0, Number(d.min_price) || 0) : undefined,
              wholesale_price: d.wholesale_price.trim() !== '' ? Math.max(0, Number(d.wholesale_price) || 0) : null,
              stock_quantity: Math.max(0, Number(d.stock_quantity) || 0),
              low_stock_threshold: Math.max(0, Number(d.low_stock_threshold) || 5),
              image_url: d.image_url,
              embedding: d.learn_visual_memory && d.embedding ? d.embedding : null,
            })),
          },
          { timeout: 15000 }
        );
        savedProducts = Array.isArray(res.products) ? res.products : [];
        signaturesSaved = Number(res.signatures_saved || 0);
        await syncProductsIntoDexie(savedProducts);
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        // Full Offline Fallback: save directly to Dexie + outbox queue (including auto-category & visual memory)
        for (const d of valid) {
          const price = Math.max(0, Number(d.price) || 0);
          const cost = Math.max(0, Number(d.cost) || 0);
          const qty = Math.max(0, Number(d.stock_quantity) || 0);
          if (d.action === 'update_existing' && d.existing_product_id) {
            if (qty > 0) {
              await adjustOfflineStock(d.existing_product_id, qty, 'Camera Digitalizer restock (offline)', 'restock');
            }
            const existing = await db.products.get(d.existing_product_id);
            if (existing) {
              savedProducts.push(existing);
              if (d.learn_visual_memory && d.embedding && d.embedding.length >= 32) {
                await db.visualSignatures.put({
                  id: `local-sig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  server_id: null,
                  product_id: existing.id,
                  product_name: existing.name,
                  category_id: existing.category_id,
                  category_name: existing.category_name,
                  embedding: d.embedding,
                  thumbnail_url: d.image_url || existing.image_url || null,
                  label: existing.name,
                  created_at: new Date().toISOString(),
                });
                signaturesSaved++;
              }
            }
          } else {
            const created = await saveOfflineProduct({
              name: d.name.trim(),
              price,
              min_price: d.min_price.trim() !== '' ? Math.min(price, Number(d.min_price) || price) : price,
              cost,
              stock_quantity: qty,
              unit: d.unit.trim() || 'pcs',
              barcode: d.barcode.trim() || null,
              sku: d.sku.trim() || null,
              category_id: d.category_id,
              category_name: d.category_name.trim() || 'General',
              image_url: d.image_url,
              low_stock_threshold: Math.max(0, Number(d.low_stock_threshold) || 5),
            });
            savedProducts.push(created);
            if (d.learn_visual_memory && d.embedding && d.embedding.length >= 32) {
              await db.visualSignatures.put({
                id: `local-sig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                server_id: null,
                product_id: created.id,
                product_name: created.name,
                category_id: created.category_id,
                category_name: created.category_name,
                embedding: d.embedding,
                thumbnail_url: d.image_url || null,
                label: created.name,
                created_at: new Date().toISOString(),
              });
              signaturesSaved++;
            }
          }
        }
      }

      setSessionSavedCount((c) => c + valid.length);
      toast.success(
        valid.length === 1
          ? t('digitalizer.savedOne', { name: valid[0].name }) + (signaturesSaved > 0 ? ' · AI Visual Memory ✓' : '')
          : t('digitalizer.savedBatch', { count: valid.length })
      );

      onSaved?.(savedProducts, intent);
      await loadStoreContext();

      if (intent === 'add_to_cart' && !embedded) {
        onClose?.();
        return;
      }

      if (returnToCamera) {
        setDraft(null);
        setLiveBarcode(null);
        setShowAdvanced(false);
        setCameraPhase('live');
        if (!streamRef.current) startCamera();
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save digitized article');
    } finally {
      setSaving(false);
    }
  }

  function handleQueueAndNext() {
    if (!draft || !draft.name.trim()) {
      toast.error(t('digitalizer.nameRequired'));
      return;
    }
    setBatchQueue((prev) => [draft, ...prev]);
    toast.success(t('digitalizer.queuedItem', { name: draft.name }));
    setDraft(null);
    setLiveBarcode(null);
    setShowAdvanced(false);
    setCameraPhase('live');
    if (!streamRef.current) startCamera();
  }

  async function handlePublishBatch() {
    if (batchQueue.length === 0) return;
    const toPublish = [...batchQueue];
    await commitDrafts(toPublish, 'saved', true);
    setBatchQueue([]);
  }

  function handleRetake() {
    setDraft(null);
    setLiveBarcode(null);
    setShowAdvanced(false);
    setCameraPhase('live');
    if (!streamRef.current) startCamera();
  }

  // Live profit margin computation on draft
  const draftMargin = useMemo(() => {
    if (!draft) return null;
    const p = Number(draft.price) || 0;
    const c = Number(draft.cost) || 0;
    if (p <= 0 || c <= 0) return null;
    const profit = p - c;
    const pct = (profit / p) * 100;
    return { profit, pct };
  }, [draft]);

  const innerContent = (
    <div className="flex flex-col gap-4">
      {/* Header strip when modal */}
      {!embedded && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-stone-200/80 dark:border-stone-800 bg-white dark:bg-stone-900 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-royal-600 text-white flex items-center justify-center shrink-0 shadow-royal-glow">
              <Sparkles size={18} />
            </div>
            <div className="min-w-0">
              <h2 className="font-display font-bold text-sm sm:text-base text-ink-900 dark:text-ink-50 truncate">
                {t('digitalizer.title')}
              </h2>
              <p className="text-[11px] text-stone-400 truncate">{t('digitalizer.subtitle')}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {sessionSavedCount > 0 && (
              <span className="badge-success tabular-nums">
                <Check size={11} /> {sessionSavedCount}
              </span>
            )}
            {onClose && (
              <button onClick={onClose} className="btn-icon" aria-label="Close">
                <X size={18} />
              </button>
            )}
          </div>
        </div>
      )}

      <div className={embedded ? 'grid grid-cols-1 lg:grid-cols-12 gap-4 items-start' : 'px-3 sm:px-5 pb-6 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start'}>
        {/* ---- LEFT: ULTRA-FAST CAMERA VIEWFINDER OR CAPTURED REVIEW ---- */}
        <div className="lg:col-span-7 space-y-3">
          {cameraPhase !== 'review' ? (
            <div className="card overflow-hidden p-0">
              {/* Top Mode Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-stone-950 text-white">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    <span className={`w-2 h-2 rounded-full ${cameraPhase === 'live' ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                    {cloudReady ? t('digitalizer.aiFastReady') : t('digitalizer.onDeviceReady')}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAutoSnap((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
                      autoSnap
                        ? 'bg-emerald-500 text-white shadow-sm'
                        : 'bg-white/10 text-stone-300 hover:bg-white/20'
                    }`}
                    title={t('digitalizer.autoSnapHint')}
                  >
                    <Gauge size={12} />
                    {autoSnap ? t('digitalizer.autoSnapOn') : t('digitalizer.autoSnapOff')}
                  </button>
                  {torchAvailable && (
                    <button
                      type="button"
                      onClick={toggleTorch}
                      className={`w-8 h-8 rounded-full flex items-center justify-center transition ${
                        torchOn ? 'bg-amber-400 text-stone-950' : 'bg-white/10 text-white hover:bg-white/20'
                      }`}
                      aria-label="Toggle flash"
                    >
                      {torchOn ? <Zap size={14} /> : <ZapOff size={14} />}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                    className="w-8 h-8 rounded-full bg-white/10 text-white hover:bg-white/20 flex items-center justify-center transition"
                    aria-label="Switch camera"
                  >
                    <SwitchCamera size={14} />
                  </button>
                </div>
              </div>

              {/* Live Video Viewport */}
              <div className="relative bg-black aspect-[4/3] sm:aspect-[16/10] overflow-hidden flex items-center justify-center">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className={`w-full h-full object-cover ${cameraPhase === 'live' ? 'opacity-100' : 'opacity-0'}`}
                />

                {/* Shutter flash burst */}
                {flashBurst && <div className="absolute inset-0 bg-white/80 pointer-events-none transition-opacity" />}

                {/* Precision Framing Reticle */}
                {cameraPhase === 'live' && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                    <div
                      className={`relative w-[72%] h-[74%] rounded-3xl border-2 transition-colors duration-200 ${
                        steadyProgress > 25 ? 'border-emerald-400 shadow-[0_0_24px_rgba(16,185,129,0.45)]' : 'border-white/55'
                      }`}
                    >
                      {/* Corner accents */}
                      <span className="absolute -top-0.5 -left-0.5 w-6 h-6 border-t-4 border-l-4 border-royal-400 rounded-tl-2xl" />
                      <span className="absolute -top-0.5 -right-0.5 w-6 h-6 border-t-4 border-r-4 border-royal-400 rounded-tr-2xl" />
                      <span className="absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-4 border-l-4 border-royal-400 rounded-bl-2xl" />
                      <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-4 border-r-4 border-royal-400 rounded-br-2xl" />

                      {/* Bottom reticle guide text */}
                      <div className="absolute bottom-2.5 inset-x-2 flex flex-col items-center gap-1">
                        {liveBarcode && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-600/90 text-white text-[11px] font-mono font-semibold shadow">
                            <ScanBarcode size={12} /> {liveBarcode}
                          </span>
                        )}
                        <span className="px-2.5 py-0.5 rounded-full bg-black/60 backdrop-blur-sm text-white text-[11px] font-medium">
                          {steadyProgress > 25
                            ? t('digitalizer.holdSteady')
                            : t('digitalizer.pointAtArticle')}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Analyzing overlay */}
                {capturing && (
                  <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center gap-2.5 text-white z-10">
                    <Loader2 size={32} className="animate-spin text-royal-400" />
                    <div className="text-sm font-semibold">{t('digitalizer.extracting')}</div>
                    <div className="text-[11px] text-stone-300">{t('digitalizer.extractingHint')}</div>
                  </div>
                )}

                {/* Camera unavailable / denied */}
                {(cameraPhase === 'denied' || cameraPhase === 'unavailable') && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 text-white gap-3">
                    <CameraOff size={32} className="text-stone-400" />
                    <div className="text-sm font-semibold">
                      {cameraPhase === 'denied' ? t('vision.cameraDenied') : t('vision.cameraUnavailable')}
                    </div>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="btn-primary !bg-white !text-stone-900"
                    >
                      <Upload size={15} /> {t('digitalizer.uploadPhoto')}
                    </button>
                  </div>
                )}
              </div>

              {/* Bottom Shutter Action Dock */}
              <div className="p-3.5 bg-white dark:bg-stone-900 border-t border-stone-200/70 dark:border-stone-800 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={capturing}
                  aria-label={t('digitalizer.uploadPhoto')}
                  className="btn-secondary !px-3.5"
                >
                  <Upload size={15} />
                  <span className="hidden xs:inline">{t('digitalizer.uploadPhoto')}</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleFileUpload}
                  className="hidden"
                />

                <button
                  type="button"
                  onClick={handleCaptureFromVideo}
                  disabled={cameraPhase !== 'live' || capturing}
                  className="flex-1 max-w-xs min-h-[50px] rounded-2xl bg-royal-600 hover:bg-royal-700 text-white font-display font-bold text-sm shadow-royal-glow flex items-center justify-center gap-2 transition active:scale-[0.97] disabled:opacity-40"
                >
                  {capturing ? <Loader2 size={18} className="animate-spin" /> : <Camera size={18} />}
                  {capturing ? t('digitalizer.extracting') : t('digitalizer.snapDigitize')}
                </button>

                {batchQueue.length > 0 && (
                  <button
                    type="button"
                    onClick={handlePublishBatch}
                    disabled={saving}
                    className="btn-success !px-3.5 shrink-0"
                  >
                    <Check size={15} />
                    <span className="tabular-nums">{batchQueue.length}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            /* ---- INSTANT DIGITIZED PRODUCT REVIEW CARD ---- */
            draft && (
              <div className="card p-4 sm:p-5 space-y-4 animate-fade-in">
                {/* Top Hero: Cropped Photo + Speed/AI Metadata */}
                <div className="flex items-start gap-3.5">
                  <div className="relative w-24 h-24 sm:w-28 sm:h-28 rounded-2xl overflow-hidden bg-stone-100 dark:bg-stone-800 border border-stone-200/80 dark:border-stone-700 shrink-0">
                    {draft.image_url ? (
                      <img src={draft.image_url} alt={draft.name} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-stone-400">
                        <Camera size={24} />
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={handleRetake}
                      className="absolute bottom-1 right-1 px-2 py-0.5 rounded-lg bg-black/70 text-white text-[10px] font-semibold flex items-center gap-1 hover:bg-black"
                    >
                      <RotateCcw size={10} /> {t('digitalizer.retake')}
                    </button>
                  </div>

                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="badge-success">
                        <Sparkles size={10} /> {draft.provider_label}
                      </span>
                      <span className="badge-neutral tabular-nums">
                        {(draft.elapsed_ms / 1000).toFixed(2)}s
                      </span>
                      {draft.visible_price_tag && (
                        <span className="badge-info tabular-nums">
                          <Tag size={10} /> {t('digitalizer.priceTagRead', { price: formatMoney(draft.visible_price_tag) })}
                        </span>
                      )}
                    </div>

                    <div>
                      <label className="label !mb-1">{t('digitalizer.productName')}</label>
                      <input
                        type="text"
                        value={draft.name}
                        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                        placeholder={t('digitalizer.productNamePlaceholder')}
                        className="input !min-h-[42px] font-semibold"
                        autoFocus
                      />
                    </div>

                    {draft.notes && <p className="text-[11px] text-stone-400 leading-snug">{draft.notes}</p>}
                  </div>
                </div>

                {/* Duplicate / Existing Product Smart Guard */}
                {draft.existing_product_summary && (
                  <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/40 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
                        <PackageCheck size={15} className="shrink-0" />
                        <span>
                          {t('digitalizer.alreadyInCatalog', {
                            name: draft.existing_product_summary.name,
                            stock: draft.existing_product_summary.stock_quantity,
                            unit: draft.existing_product_summary.unit,
                          })}
                        </span>
                      </div>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDraft({ ...draft, action: 'update_existing' })}
                        className={`flex-1 py-1.5 px-2.5 rounded-xl text-xs font-semibold transition ${
                          draft.action === 'update_existing'
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : 'bg-white dark:bg-stone-900 text-stone-600 border border-stone-200'
                        }`}
                      >
                        {t('digitalizer.restockUpdateExisting')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDraft({ ...draft, action: 'create_new' })}
                        className={`flex-1 py-1.5 px-2.5 rounded-xl text-xs font-semibold transition ${
                          draft.action === 'create_new'
                            ? 'bg-stone-900 text-white shadow-sm'
                            : 'bg-white dark:bg-stone-900 text-stone-600 border border-stone-200'
                        }`}
                      >
                        {t('digitalizer.createNewVariant')}
                      </button>
                    </div>
                  </div>
                )}

                {/* Category + Unit + Barcode row */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between mb-1">
                      <label className="label !mb-0">{t('products.category')}</label>
                      <button
                        type="button"
                        onClick={() => {
                          setCustomCategoryMode((m) => !m);
                          if (!customCategoryMode) setDraft({ ...draft, category_id: null });
                        }}
                        className="text-[11px] font-semibold text-royal-600 hover:underline"
                      >
                        {customCategoryMode ? t('digitalizer.pickExistingCat') : t('digitalizer.newCategoryInline')}
                      </button>
                    </div>
                    {customCategoryMode || !draft.category_id ? (
                      <div className="relative">
                        <input
                          type="text"
                          value={draft.category_name}
                          onChange={(e) => {
                            const val = e.target.value;
                            const match = categories.find((c) => c.name.toLowerCase() === val.trim().toLowerCase());
                            setDraft({ ...draft, category_name: val, category_id: match ? match.id : null });
                          }}
                          placeholder="e.g. Beverages, Mayonnaise..."
                          className="input !min-h-[42px]"
                        />
                        {!draft.category_id && draft.category_name.trim() && (
                          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 badge-info text-[10px]">
                            + New
                          </span>
                        )}
                      </div>
                    ) : (
                      <select
                        value={draft.category_id ?? ''}
                        onChange={(e) => {
                          const id = Number(e.target.value) || null;
                          const cat = categories.find((c) => c.id === id);
                          setDraft({ ...draft, category_id: id, category_name: cat?.name || 'General' });
                        }}
                        className="input !min-h-[42px]"
                      >
                        <option value="">— {t('products.noCategory')} —</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div>
                    <label className="label !mb-1">{t('products.unit')}</label>
                    <select
                      value={UNIT_OPTIONS.includes(draft.unit) ? draft.unit : 'pcs'}
                      onChange={(e) => setDraft({ ...draft, unit: e.target.value })}
                      className="input !min-h-[42px]"
                    >
                      {UNIT_OPTIONS.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Pricing + Stock Smart Strip */}
                <div className="inset-well space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="label !mb-1">{t('products.sellPrice')}</label>
                      <input
                        type="number"
                        inputMode="decimal"
                        value={draft.price}
                        onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                        placeholder="0"
                        className="input !min-h-[42px] font-bold tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="label !mb-1">{t('products.costPrice')}</label>
                      <input
                        type="number"
                        inputMode="decimal"
                        value={draft.cost}
                        onChange={(e) => setDraft({ ...draft, cost: e.target.value })}
                        placeholder="0"
                        className="input !min-h-[42px] tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="label !mb-1">
                        {draft.action === 'update_existing' ? t('digitalizer.addStock') : t('products.stock')}
                      </label>
                      <input
                        type="number"
                        inputMode="numeric"
                        value={draft.stock_quantity}
                        onChange={(e) => setDraft({ ...draft, stock_quantity: e.target.value })}
                        placeholder="1"
                        className="input !min-h-[42px] font-bold tabular-nums"
                      />
                    </div>
                  </div>

                  {/* Quick 1-Tap Margin Calculators when cost is entered */}
                  {Number(draft.cost) > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-stone-500 font-medium">{t('digitalizer.quickMarkup')}:</span>
                        {[15, 25, 35].map((pct) => {
                          const suggested = roundCleanPrice(Number(draft.cost) * (1 + pct / 100));
                          return (
                            <button
                              key={pct}
                              type="button"
                              onClick={() =>
                                setDraft({
                                  ...draft,
                                  price: String(suggested),
                                  min_price: String(roundCleanPrice(Number(draft.cost) * 1.08)),
                                })
                              }
                              className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white dark:bg-stone-800 border border-stone-200 dark:border-stone-700 hover:border-royal-400 text-ink-800 dark:text-ink-100 tabular-nums transition"
                            >
                              +{pct}% ({formatMoney(suggested)})
                            </button>
                          );
                        })}
                      </div>
                      {draftMargin && (
                        <span className={draftMargin.profit >= 0 ? 'badge-success tabular-nums' : 'badge-danger tabular-nums'}>
                          {draftMargin.profit >= 0 ? '+' : ''}
                          {formatMoney(draftMargin.profit)} ({draftMargin.pct.toFixed(0)}%)
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Expandable Wholesale, Brand, Barcode & SKU Details */}
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-stone-50 dark:bg-stone-800/50 text-xs font-semibold text-stone-600 dark:text-stone-300"
                >
                  <span className="flex items-center gap-1.5">
                    <ScanBarcode size={14} />
                    {t('digitalizer.moreDetails')}
                    {draft.barcode ? ` · ${draft.barcode}` : ''}
                    {draft.brand ? ` · ${draft.brand}` : ''}
                  </span>
                  {showAdvanced ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>

                {showAdvanced && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 animate-fade-in">
                    <div>
                      <label className="label !mb-1">{t('products.barcode')}</label>
                      <input
                        type="text"
                        value={draft.barcode}
                        onChange={(e) => setDraft({ ...draft, barcode: e.target.value })}
                        className="input !min-h-[40px] font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="label !mb-1">SKU</label>
                      <input
                        type="text"
                        value={draft.sku}
                        onChange={(e) => setDraft({ ...draft, sku: e.target.value })}
                        className="input !min-h-[40px] font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="label !mb-1">{t('digitalizer.brand')}</label>
                      <input
                        type="text"
                        value={draft.brand}
                        onChange={(e) => setDraft({ ...draft, brand: e.target.value })}
                        className="input !min-h-[40px] text-xs"
                      />
                    </div>
                    <div>
                      <label className="label !mb-1">{t('digitalizer.sizeWeight')}</label>
                      <input
                        type="text"
                        value={draft.size_label}
                        onChange={(e) => setDraft({ ...draft, size_label: e.target.value })}
                        className="input !min-h-[40px] text-xs"
                      />
                    </div>
                    <div>
                      <label className="label !mb-1">{t('digitalizer.wholesalePrice')}</label>
                      <input
                        type="number"
                        inputMode="decimal"
                        value={draft.wholesale_price}
                        onChange={(e) => setDraft({ ...draft, wholesale_price: e.target.value })}
                        className="input !min-h-[40px] text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="label !mb-1">{t('digitalizer.unitsPerPack')}</label>
                      <input
                        type="number"
                        inputMode="numeric"
                        value={draft.units_per_pack}
                        onChange={(e) => setDraft({ ...draft, units_per_pack: Math.max(1, Number(e.target.value) || 1) })}
                        className="input !min-h-[40px] text-xs tabular-nums"
                      />
                    </div>
                  </div>
                )}

                {/* Auto-Learn Visual Memory Toggle */}
                {draft.embedding && (
                  <label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={draft.learn_visual_memory}
                      onChange={(e) => setDraft({ ...draft, learn_visual_memory: e.target.checked })}
                      className="rounded border-stone-300 text-royal-600 focus:ring-royal-500"
                    />
                    <Brain size={14} className="text-emerald-600 shrink-0" />
                    <span>{t('digitalizer.autoLearnVisual')}</span>
                  </label>
                )}

                {/* Primary Commit Buttons */}
                <div className="flex flex-wrap gap-2 pt-1">
                  {fromPos ? (
                    <>
                      <button
                        type="button"
                        disabled={saving || !draft.name.trim()}
                        onClick={() => commitDrafts([draft], 'add_to_cart', false)}
                        className="flex-1 min-h-[48px] rounded-2xl bg-royal-600 hover:bg-royal-700 text-white font-semibold text-xs sm:text-sm shadow-royal-glow flex items-center justify-center gap-2 transition active:scale-[0.98] disabled:opacity-40"
                      >
                        {saving ? <Loader2 size={16} className="animate-spin" /> : <ShoppingCart size={16} />}
                        {t('digitalizer.saveAndAddToCart')}
                      </button>
                      <button
                        type="button"
                        disabled={saving || !draft.name.trim()}
                        onClick={() => commitDrafts([draft], 'saved', true)}
                        className="btn-primary !min-h-[48px]"
                      >
                        <Plus size={15} /> {t('digitalizer.saveAndNext')}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={saving || !draft.name.trim()}
                        onClick={() => commitDrafts([draft], 'saved', true)}
                        className="flex-1 min-h-[48px] rounded-2xl bg-royal-600 hover:bg-royal-700 text-white font-semibold text-xs sm:text-sm shadow-royal-glow flex items-center justify-center gap-2 transition active:scale-[0.98] disabled:opacity-40"
                      >
                        {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                        {t('digitalizer.saveAndNext')}
                      </button>
                      <button
                        type="button"
                        disabled={saving || !draft.name.trim()}
                        onClick={handleQueueAndNext}
                        className="btn-secondary !min-h-[48px]"
                      >
                        <Layers size={15} /> {t('digitalizer.queueBatch')}
                      </button>
                    </>
                  )}
                </div>
              </div>
            )
          )}
        </div>

        {/* ---- RIGHT: RAPID-FIRE BATCH QUEUE & SMART TIPS ---- */}
        <div className="lg:col-span-5 space-y-3">
          <div className="card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-royal-50 text-royal-600 flex items-center justify-center">
                  <Layers size={15} />
                </div>
                <div>
                  <div className="text-sm font-bold text-ink-900 dark:text-ink-50">{t('digitalizer.batchQueueTitle')}</div>
                  <div className="text-[11px] text-stone-400">
                    {t('digitalizer.batchQueueCount', { count: batchQueue.length })}
                  </div>
                </div>
              </div>
              {batchQueue.length > 0 && (
                <button
                  type="button"
                  onClick={handlePublishBatch}
                  disabled={saving}
                  className="btn-primary !min-h-[36px] !px-3"
                >
                  {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                  {t('digitalizer.publishAll', { count: batchQueue.length })}
                </button>
              )}
            </div>

            {batchQueue.length === 0 ? (
              <div className="inset-well text-center py-6 space-y-1.5">
                <Sparkles size={22} className="mx-auto text-royal-500 opacity-75" />
                <div className="text-xs font-semibold text-ink-800 dark:text-ink-100">{t('digitalizer.howItWorksTitle')}</div>
                <p className="text-[11px] text-stone-500 leading-relaxed max-w-xs mx-auto">
                  {t('digitalizer.howItWorksBody')}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-stone-200/70 dark:divide-stone-800 max-h-[340px] overflow-y-auto">
                {batchQueue.map((item) => (
                  <li key={item.id} className="py-2.5 flex items-center gap-2.5">
                    {item.image_url ? (
                      <img src={item.image_url} alt={item.name} className="w-11 h-11 rounded-xl object-cover shrink-0 border border-stone-200" />
                    ) : (
                      <div className="w-11 h-11 rounded-xl bg-stone-100 flex items-center justify-center shrink-0 text-stone-400">
                        <Camera size={16} />
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-semibold text-ink-900 dark:text-ink-50 truncate">{item.name}</div>
                      <div className="text-[11px] text-stone-400 flex items-center gap-1.5 tabular-nums">
                        <span>{item.category_name}</span>
                        <span>·</span>
                        <span className="font-semibold text-ink-700 dark:text-ink-200">
                          {formatMoney(Number(item.price) || 0)}
                        </span>
                        <span>·</span>
                        <span>+{item.stock_quantity} {item.unit}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setBatchQueue((prev) => prev.filter((x) => x.id !== item.id))}
                      className="w-8 h-8 rounded-xl text-stone-400 hover:text-danger hover:bg-danger-soft flex items-center justify-center shrink-0"
                      aria-label="Remove from queue"
                    >
                      <Trash2 size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Ultra-fast capability highlights */}
          <div className="inset-well space-y-2 text-[11px] text-stone-500 dark:text-stone-400">
            <div className="font-semibold text-ink-800 dark:text-ink-200 flex items-center gap-1.5">
              <Zap size={13} className="text-amber-500" /> {t('digitalizer.smartCapabilities')}
            </div>
            <ul className="space-y-1 list-disc list-inside">
              <li>{t('digitalizer.cap1')}</li>
              <li>{t('digitalizer.cap2')}</li>
              <li>{t('digitalizer.cap3')}</li>
              <li>{t('digitalizer.cap4')}</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );

  if (embedded) {
    return innerContent;
  }

  return (
    <div className="fixed inset-0 z-50 bg-canvas dark:bg-stone-950 flex flex-col pt-safe animate-fade-in">
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">{innerContent}</div>
    </div>
  );
}
