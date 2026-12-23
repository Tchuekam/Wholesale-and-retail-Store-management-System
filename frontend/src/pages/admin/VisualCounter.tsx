import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Camera,
  CameraOff,
  ScanEye,
  ScanLine,
  SwitchCamera,
  Zap,
  ZapOff,
  Upload,
  Plus,
  Minus,
  Trash2,
  CheckCircle2,
  Sparkles,
  Loader2,
  RefreshCw,
  Tag,
  PackagePlus,
  Layers,
  Crosshair,
  RotateCcw,
  Brain,
  Sliders,
  KeyRound,
  ShoppingCart,
  Eye,
  EyeOff,
  Search,
  Check,
  X,
  ReceiptText,
  AlertTriangle,
  ShieldCheck,
  Wand2,
} from 'lucide-react';
import { ProductDigitalizer } from '../../components/ProductDigitalizer';
import { ReceiptScanner } from '../../components/ReceiptScanner';
import { api, shouldFallBackOffline } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { db, generateUuid } from '../../db/dexie';
import {
  getOfflineProducts,
  getOfflineCategories,
  adjustOfflineStock,
  saveOfflineProduct,
} from '../../lib/offlineData';
import {
  captureFrameAsJpeg,
  analyzeFrameLocally,
  cropThumbnail,
  detectBarcodesInCanvas,
  type VisualCatalogProduct,
  type VisualCategory,
  type VisualDetectionItem,
} from '../../lib/visualCounter';
import {
  neuralVision,
  type LiveArDetection,
  type NeuralEngineStatus,
  type VisualSignatureEntry,
} from '../../lib/neuralVision';
import { useToast } from '../../components/ui/Toast';
import { useI18n, useT } from '../../lib/i18n';
import { formatMoney } from '../../lib/format';

type CameraPhase = 'starting' | 'live' | 'frozen' | 'denied' | 'unavailable';
type ApplyMode = 'set_stock' | 'add_stock' | 'categorize_only';
type CounterMode = 'ai_inspect' | 'digitize' | 'receipt' | 'visual' | 'teach' | 'barcode_tally';
type InspectTask = 'shelf_audit' | 'price_check' | 'expiry_damage' | 'visual_checkout' | 'ask_ai';

interface VisionProviderInfo {
  id: string;
  name: string;
  configured: boolean;
  keys: number;
  models: number;
}

interface VisionInspectResult {
  mode: 'cloud_ai' | 'local_fallback';
  cloud_ai_ready: boolean;
  provider: string;
  task: InspectTask;
  headline: string | null;
  summary: string | null;
  score: number | null;
  findings: { severity: 'critical' | 'warning' | 'ok' | 'info'; title: string; detail: string }[];
  matched_items: {
    label: string;
    matched_product_id: number | null;
    matched_product_name: string | null;
    catalog_price: number | null;
    current_stock: number | null;
    count: number;
    detected_price: number | null;
    expiry_date: string | null;
    condition: 'good' | 'damaged' | 'near_expiry' | 'expired';
  }[];
  price_mismatches: {
    product_name: string;
    matched_product_id: number | null;
    tag_price: number;
    catalog_price: number;
    diff: number;
    note: string | null;
  }[];
  recommendations: string[];
}

interface VisionCapabilities {
  cloud_ai_ready: boolean;
  provider: string;
  gemini_configured?: boolean;
  groq_configured?: boolean;
  openrouter_configured?: boolean;
  mistral_configured?: boolean;
  github_configured?: boolean;
  gemini_source?: 'store' | 'server' | 'none';
  groq_source?: 'store' | 'server' | 'none';
  store_gemini_masked?: string | null;
  store_groq_masked?: string | null;
  gemini_model?: string;
  groq_vision_model?: string;
  vision_providers?: VisionProviderInfo[];
  signatures_count?: number;
  trained_products_count?: number;
}

const BOX_COLORS = ['#12855A', '#2563EB', '#C97E14', '#9333EA', '#DC2626', '#0D9488'];
export const VISION_POS_HANDOFF_KEY = 'magida_vision_cart_handoff';

export default function VisualCounter() {
  const t = useT();
  const { language } = useI18n();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const toast = useToast();
  const isAdmin = user?.role === 'admin';

  const videoRef = useRef<HTMLVideoElement>(null);
  const arCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  const cameraReqIdRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const teachFileInputRef = useRef<HTMLInputElement>(null);
  const barcodeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastBarcodeRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const frozenCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Store catalog, capabilities & visual memory signatures
  const [products, setProducts] = useState<VisualCatalogProduct[]>([]);
  const [categories, setCategories] = useState<VisualCategory[]>([]);
  const [capabilities, setCapabilities] = useState<VisionCapabilities>({
    cloud_ai_ready: false,
    provider: 'On-Device Neural Vision (MediaPipe)',
  });
  const [signatures, setSignatures] = useState<VisualSignatureEntry[]>([]);

  // Neural engine state
  const [neuralStatus, setNeuralStatus] = useState<NeuralEngineStatus>(() => neuralVision.getStatus().status);
  const [liveArEnabled, setLiveArEnabled] = useState(true);
  const [sensitivity, setSensitivity] = useState(0.26); // 0.15..0.70 (lower = detects more)
  const [liveDetections, setLiveDetections] = useState<LiveArDetection[]>([]);

  // Cloud AI config drawer (admin only)
  const [showAiConfig, setShowAiConfig] = useState(false);
  const [geminiInput, setGeminiInput] = useState('');
  const [groqInput, setGroqInput] = useState('');
  const [savingKeys, setSavingKeys] = useState(false);

  // Camera state
  const initialModeParam = searchParams.get('mode');
  const [counterMode, setCounterMode] = useState<CounterMode>(
    initialModeParam === 'ai_inspect' ||
      initialModeParam === 'digitize' ||
      initialModeParam === 'receipt' ||
      initialModeParam === 'visual' ||
      initialModeParam === 'teach' ||
      initialModeParam === 'barcode_tally'
      ? initialModeParam
      : 'ai_inspect'
  );

  useEffect(() => {
    const m = searchParams.get('mode');
    if (
      m === 'ai_inspect' ||
      m === 'digitize' ||
      m === 'receipt' ||
      m === 'visual' ||
      m === 'teach' ||
      m === 'barcode_tally'
    ) {
      setCounterMode(m);
    }
  }, [searchParams]);

  // AI Vision Lab & AI focus state
  const [inspectTask, setInspectTask] = useState<InspectTask>('shelf_audit');
  const [inspectQuestion, setInspectQuestion] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<VisionInspectResult | null>(null);
  const [promptHint, setPromptHint] = useState('');
  const [cameraPhase, setCameraPhase] = useState<CameraPhase>('starting');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  // Teach AI state
  const [teachProductId, setTeachProductId] = useState<number | null>(null);
  const [teachSearch, setTeachSearch] = useState('');
  const [teaching, setTeaching] = useState(false);

  // Captured snapshot & analysis state
  const [frozenUrl, setFrozenUrl] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [sceneSummary, setSceneSummary] = useState<string | null>(null);
  const [lastEngineUsed, setLastEngineUsed] = useState<string | null>(null);

  // Running session tally (persists across multiple shelf photos!)
  const [sessionItems, setSessionItems] = useState<VisualDetectionItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [applyMode, setApplyMode] = useState<ApplyMode>('set_stock');
  const [applying, setApplying] = useState(false);
  const [savingLookId, setSavingLookId] = useState<string | null>(null);

  // Load store catalog, categories, capabilities & trained visual memory signatures
  const loadCatalogAndMemory = useCallback(async () => {
    try {
      const [p, c, cap, sigRes] = await Promise.all([
        api.get<VisualCatalogProduct[]>('/products', { timeout: 6000 }),
        api.get<VisualCategory[]>('/products/categories/all', { timeout: 6000 }),
        api
          .get<VisionCapabilities>('/vision/capabilities', { timeout: 5000 })
          .catch(() => ({ cloud_ai_ready: false, provider: 'On-Device Neural Vision (MediaPipe)' })),
        api
          .get<{ signatures: any[] }>('/vision/signatures', { timeout: 6000 })
          .catch(() => null),
      ]);

      const prodList = Array.isArray(p) ? p : [];
      setProducts(prodList);
      setCategories(Array.isArray(c) ? c : []);
      setCapabilities(cap);

      if (sigRes && Array.isArray(sigRes.signatures)) {
        const mapped: VisualSignatureEntry[] = sigRes.signatures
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
            created_at: s.created_at || new Date().toISOString(),
          }));
        setSignatures(mapped);

        // Sync signatures to Dexie while preserving locally-trained offline signatures
        try {
          const localOnly = await db.visualSignatures.filter((s) => s.server_id == null).toArray();
          await db.visualSignatures.clear();
          const toStore = [
            ...mapped.map((m) => ({
              id: m.id,
              server_id: Number(m.id) || null,
              product_id: m.product_id,
              product_name: m.product_name,
              category_id: m.category_id,
              category_name: m.category_name,
              embedding: m.embedding,
              thumbnail_url: m.thumbnail_url,
              label: m.label,
              created_at: m.created_at || new Date().toISOString(),
            })),
            ...localOnly,
          ];
          if (toStore.length > 0) {
            await db.visualSignatures.bulkPut(toStore);
          }
          if (localOnly.length > 0) {
            setSignatures([...localOnly, ...mapped]);
          }
        } catch {
          // ignore local Dexie quota issues
        }
      } else {
        const localSigs = await db.visualSignatures.toArray().catch(() => []);
        setSignatures(localSigs);
      }

      if (prodList.length > 0) {
        setTeachProductId((cur) => cur ?? prodList[0].id);
      }
    } catch {
      const [localP, localC, localSigs] = await Promise.all([
        getOfflineProducts(),
        getOfflineCategories(),
        db.visualSignatures.toArray().catch(() => []),
      ]);
      const prodList = localP as unknown as VisualCatalogProduct[];
      setProducts(prodList);
      setCategories(localC);
      setSignatures(localSigs);
      setCapabilities({ cloud_ai_ready: false, provider: 'On-Device Neural Vision (Offline)' });
      if (prodList.length > 0) {
        setTeachProductId((cur) => cur ?? prodList[0].id);
      }
    }
  }, []);

  // Initialize MediaPipe Neural Vision Engine in background on mount
  useEffect(() => {
    try {
      localStorage.setItem('magida_vision_visited', '1');
    } catch {
      // ignore private storage restrictions
    }
    loadCatalogAndMemory();
    neuralVision.init((status) => setNeuralStatus(status));
  }, [loadCatalogAndMemory]);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
    cameraReqIdRef.current += 1;
    setTorchOn(false);
    setLiveDetections([]);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cameraReqIdRef.current += 1;
    };
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    const reqId = ++cameraReqIdRef.current;
    setFrozenUrl(null);
    frozenCanvasRef.current = null;

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setCameraPhase('unavailable');
      return;
    }

    setCameraPhase('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (!mountedRef.current || reqId !== cameraReqIdRef.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
      if (!mountedRef.current || reqId !== cameraReqIdRef.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        if (streamRef.current === stream) streamRef.current = null;
        return;
      }
      const track = stream.getVideoTracks()[0];
      setTorchAvailable(Boolean((track?.getCapabilities?.() as any)?.torch));
      setCameraPhase('live');
    } catch (err: any) {
      if (!mountedRef.current || reqId !== cameraReqIdRef.current) return;
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
        setCameraPhase('denied');
      } else {
        setCameraPhase('unavailable');
      }
    }
  }, [facingMode, stopCamera]);

  // Sync camera stream cleanly: release VisualCounter's own stream when embedded
  // ProductDigitalizer or ReceiptScanner owns the camera so Android/desktop cameras never collide.
  useEffect(() => {
    if (counterMode === 'digitize' || counterMode === 'receipt') {
      stopCamera();
      return;
    }
    startCamera();
    return () => stopCamera();
  }, [counterMode, startCamera, stopCamera]);

  function selectMode(next: CounterMode) {
    setCounterMode(next);
    setSearchParams(next === 'digitize' ? {} : { mode: next }, { replace: true });
  }

  // Real-Time AR Neural Detection Loop (~5 FPS) when live + visual mode + detector ready
  useEffect(() => {
    const arCanvas = arCanvasRef.current;
    const clearOverlay = () => {
      if (!arCanvas) return;
      const ctx = arCanvas.getContext('2d');
      ctx?.clearRect(0, 0, arCanvas.width, arCanvas.height);
    };

    if (
      cameraPhase !== 'live' ||
      counterMode !== 'visual' ||
      !liveArEnabled ||
      analyzing ||
      (neuralStatus !== 'ready' && neuralStatus !== 'degraded' && neuralStatus !== 'loading_models')
    ) {
      clearOverlay();
      setLiveDetections([]);
      return;
    }

    let cancelled = false;
    const timer = window.setInterval(() => {
      if (cancelled || document.hidden) return;
      const video = videoRef.current;
      const canvas = arCanvasRef.current;
      if (!video || !canvas || video.readyState < 2 || !video.videoWidth) return;

      const dets = neuralVision.detectLiveVideoFrame(video, sensitivity);
      if (cancelled) return;
      setLiveDetections(dets);

      const cw = canvas.clientWidth || 640;
      const ch = canvas.clientHeight || 480;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cw, ch);

      // Compute object-cover projection transform so AR boxes align pixel-perfectly with the video
      const vAspect = video.videoWidth / Math.max(1, video.videoHeight);
      const cAspect = cw / Math.max(1, ch);
      let renderW = cw;
      let renderH = ch;
      let offsetX = 0;
      let offsetY = 0;
      if (vAspect > cAspect) {
        renderH = ch;
        renderW = ch * vAspect;
        offsetX = (cw - renderW) / 2;
      } else {
        renderW = cw;
        renderH = cw / vAspect;
        offsetY = (ch - renderH) / 2;
      }

      dets.forEach((d, idx) => {
        const color = BOX_COLORS[idx % BOX_COLORS.length];
        const x = offsetX + d.bbox.x * renderW;
        const y = offsetY + d.bbox.y * renderH;
        const w = d.bbox.w * renderW;
        const h = d.bbox.h * renderH;
        const corner = Math.max(10, Math.min(20, Math.min(w, h) * 0.25));

        // Subtle fill
        ctx.fillStyle = `${color}1C`;
        ctx.fillRect(x, y, w, h);

        // Sharp AR corner brackets
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        // Top-left
        ctx.moveTo(x, y + corner);
        ctx.lineTo(x, y);
        ctx.lineTo(x + corner, y);
        // Top-right
        ctx.moveTo(x + w - corner, y);
        ctx.lineTo(x + w, y);
        ctx.lineTo(x + w, y + corner);
        // Bottom-right
        ctx.moveTo(x + w, y + h - corner);
        ctx.lineTo(x + w, y + h);
        ctx.lineTo(x + w - corner, y + h);
        // Bottom-left
        ctx.moveTo(x + corner, y + h);
        ctx.lineTo(x, y + h);
        ctx.lineTo(x, y + h - corner);
        ctx.stroke();

        // Crisp pill label
        const text = `${d.label} ${Math.round(d.score * 100)}%`;
        ctx.font = '700 11px system-ui, -apple-system, sans-serif';
        const tw = ctx.measureText(text).width + 14;
        const lx = Math.max(6, Math.min(cw - tw - 6, x));
        const ly = y > 24 ? y - 22 : y + 6;

        ctx.fillStyle = color;
        ctx.beginPath();
        if (typeof (ctx as any).roundRect === 'function') {
          (ctx as any).roundRect(lx, ly, tw, 18, 9);
        } else {
          ctx.rect(lx, ly, tw, 18);
        }
        ctx.fill();

        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(text, lx + 7, ly + 12.5);
      });

      ctx.restore();
    }, 200);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      clearOverlay();
    };
  }, [cameraPhase, counterMode, liveArEnabled, analyzing, neuralStatus, sensitivity]);

  // Continuous rapid barcode + QR tally loop (supports Android Chrome, Desktop & iOS Safari via jsQR!)
  useEffect(() => {
    if (counterMode !== 'barcode_tally' || cameraPhase !== 'live') return;

    let cancelled = false;
    const timer = window.setInterval(async () => {
      if (cancelled || document.hidden) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth) return;

      if (!barcodeCanvasRef.current) barcodeCanvasRef.current = document.createElement('canvas');
      const bcCanvas = barcodeCanvasRef.current;
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      bcCanvas.width = Math.max(64, Math.round(video.videoWidth * scale));
      bcCanvas.height = Math.max(64, Math.round(video.videoHeight * scale));
      const ctx = bcCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, bcCanvas.width, bcCanvas.height);

      try {
        const hits = await detectBarcodesInCanvas(bcCanvas);
        const code = hits[0]?.code;
        if (code && !cancelled) {
          const now = Date.now();
          if (code !== lastBarcodeRef.current.code || now - lastBarcodeRef.current.at > 1400) {
            lastBarcodeRef.current = { code, at: now };
            navigator.vibrate?.(45);
            handleBarcodeHit(code);
          }
        }
      } catch {
        // transient frame decode error
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [counterMode, cameraPhase, products, categories]);

  function handleBarcodeHit(code: string) {
    const lower = code.toLowerCase();
    const matched = products.find(
      (p) => (p.barcode && p.barcode.trim().toLowerCase() === lower) || (p.sku && p.sku.trim().toLowerCase() === lower)
    );

    setSessionItems((prev) => {
      const existingIdx = prev.findIndex(
        (it) =>
          (matched && it.matched_product_id === matched.id) ||
          (it.barcode && it.barcode.toLowerCase() === lower)
      );
      if (existingIdx >= 0) {
        const next = [...prev];
        next[existingIdx] = { ...next[existingIdx], count: next[existingIdx].count + 1 };
        setSelectedId(next[existingIdx].detection_id);
        return next;
      }
      const newItem: VisualDetectionItem = {
        detection_id: `tally-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label: matched ? matched.name : `Barcode ${code}`,
        count: 1,
        confidence: matched ? 0.99 : 0.92,
        unit: matched?.unit || 'pcs',
        matched_product_id: matched ? matched.id : null,
        matched_product_name: matched ? matched.name : null,
        current_stock: matched ? Number(matched.stock_quantity) : null,
        price: matched ? Number(matched.price) : 0,
        cost: matched ? Number(matched.cost) : 0,
        category_id: matched?.category_id ?? null,
        category_name: matched?.category_name || categories[0]?.name || 'General',
        barcode: code,
        bbox: null,
        pins: [],
        thumbnail_url: matched?.image_url || null,
        source: 'barcode',
        create_if_new: !matched,
      };
      setSelectedId(newItem.detection_id);
      return [newItem, ...prev];
    });
    toast.success(matched ? `+1 ${matched.name}` : `+1 Barcode ${code}`);
  }

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as any] });
      setTorchOn((v) => !v);
    } catch {
      setTorchAvailable(false);
    }
  }

  /**
   * 4-Engine Hybrid Deep Snapshot Analyzer:
   *   1. Cloud Multimodal Vision (Gemini 4 Hydrogen -> Groq Llama 4 Vision) when configured
   *   2. On-Device MediaPipe Neural Engine (EfficientDet-Lite0 + MobileNetV3 Visual Memory + EfficientNet-Lite2 + Barcode/QR)
   *   3. Graceful fallback to basic local CV only if MediaPipe WASM couldn't load offline
   */
  async function analyzeCanvasFrame(canvas: HTMLCanvasElement, base64: string, dataUrl: string) {
    setAnalyzing(true);
    setSceneSummary(null);
    try {
      frozenCanvasRef.current = canvas;
      setFrozenUrl(dataUrl);
      setCameraPhase('frozen');

      let detectedItems: VisualDetectionItem[] = [];
      let summary: string | null = null;
      let providerUsed = 'MediaPipe Neural Engine';

      // Ensure neural engine is initialized if not yet ready (max 4s wait so UI never hangs)
      if (neuralStatus === 'idle' || neuralStatus === 'loading_detector') {
        await Promise.race([
          neuralVision.init((s) => setNeuralStatus(s)),
          new Promise((r) => setTimeout(r, 4000)),
        ]);
      }

      // Engine 1: Cloud Multimodal Vision (Gemini 4 Hydrogen / Groq Llama 4 Scout)
      if (capabilities.cloud_ai_ready) {
        try {
          const res = await api.post<{
            mode: 'cloud_ai' | 'local_fallback';
            cloud_ai_ready: boolean;
            provider: string;
            scene_summary: string | null;
            items: any[];
          }>(
            '/vision/analyze',
            {
              image_base64: base64,
              mime_type: 'image/jpeg',
              language,
              prompt_hint: promptHint.trim() || undefined,
            },
            { timeout: 28000 }
          );

          if (res?.mode === 'cloud_ai' && Array.isArray(res.items) && res.items.length > 0) {
            providerUsed = res.provider || 'Cloud AI Vision';
            summary = res.scene_summary;
            detectedItems = res.items.map((item: any, idx: number) => {
              const box = item.bbox || null;
              const unitPts: Array<{ x: number; y: number }> | null = Array.isArray(item.unit_points) && item.unit_points.length > 0
                ? item.unit_points
                : null;
              const pins = unitPts
                ? unitPts.map((pt, pIdx) => ({
                    id: `pin-ai-${idx}-${pIdx}-${Date.now()}`,
                    x: pt.x,
                    y: pt.y,
                  }))
                : box
                  ? Array.from({ length: Math.min(item.count || 1, 20) }, (_, pIdx) => ({
                      id: `pin-ai-${idx}-${pIdx}-${Date.now()}`,
                      x: Math.min(0.96, Math.max(0.04, box.x + (box.w * (pIdx + 1)) / (Math.min(item.count || 1, 20) + 1))),
                      y: Math.min(0.96, Math.max(0.04, box.y + box.h / 2)),
                    }))
                  : [];

              // Also compute neural embedding on the crop so user can 1-tap "Teach AI" right away!
              const emb = neuralVision.computeEmbedding(canvas, box);
              return {
                ...item,
                pins,
                embedding: emb,
                thumbnail_url:
                  products.find((p) => p.id === item.matched_product_id)?.image_url || cropThumbnail(canvas, box),
                create_if_new: !item.matched_product_id,
              };
            });
          }
        } catch {
          // Offline or timeout — seamlessly drop down to On-Device Neural Engine
        }
      }

      // Engine 2: On-Device MediaPipe Neural Engine (EfficientDet + MobileNetV3 Visual Memory + EfficientNet-Lite2 + Barcode/QR)
      if (detectedItems.length === 0) {
        const engineInfo = neuralVision.getStatus();
        if (engineInfo.hasDetector || engineInfo.hasEmbedder || engineInfo.hasClassifier) {
          const neural = await neuralVision.analyzeSnapshot(canvas, products, categories, signatures, {
            minScore: sensitivity,
            memoryThreshold: 0.7,
          });
          detectedItems = neural.items;
          summary = neural.scene_summary;
          providerUsed = neural.engine_label;
        }
      }

      // Engine 3: Ultimate offline fallback if MediaPipe WASM failed to download on first offline boot
      if (detectedItems.length === 0 && neuralVision.getStatus().status === 'error') {
        const local = await analyzeFrameLocally(canvas, products, categories);
        detectedItems = local.items;
        summary = local.scene_summary;
        providerUsed = 'Basic On-Device Vision Fallback';
      }

      setLastEngineUsed(providerUsed);
      setSceneSummary(summary);

      // Merge into running session tally (sum counts for matching catalog product IDs)
      setSessionItems((prev) => {
        const merged = [...prev];
        for (const item of detectedItems) {
          const existingIdx = item.matched_product_id
            ? merged.findIndex((m) => m.matched_product_id === item.matched_product_id)
            : -1;
          if (existingIdx >= 0) {
            merged[existingIdx] = {
              ...merged[existingIdx],
              count: merged[existingIdx].count + item.count,
              bbox: item.bbox || merged[existingIdx].bbox,
              pins: [...merged[existingIdx].pins, ...item.pins],
              embedding: item.embedding || merged[existingIdx].embedding,
            };
          } else {
            merged.unshift(item);
          }
        }
        return merged;
      });

      if (detectedItems[0]) {
        setSelectedId(detectedItems[0].detection_id);
      } else {
        const manualId = `manual-${Date.now()}`;
        const manualGroup: VisualDetectionItem = {
          detection_id: manualId,
          label: t('vision.manualItemLabel'),
          count: 0,
          confidence: 1,
          unit: 'pcs',
          matched_product_id: null,
          matched_product_name: null,
          current_stock: null,
          price: 0,
          cost: 0,
          category_id: categories[0]?.id ?? null,
          category_name: categories[0]?.name || 'General',
          bbox: null,
          pins: [],
          thumbnail_url: cropThumbnail(canvas, null),
          source: 'manual',
          create_if_new: false,
          embedding: neuralVision.computeEmbedding(canvas, null),
        };
        setSessionItems((prev) => [manualGroup, ...prev]);
        setSelectedId(manualId);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Could not analyze camera frame');
    } finally {
      setAnalyzing(false);
    }
  }

  /** Run Cloud AI Vision Lab inspection on a captured or uploaded frame */
  async function runAiLabInspection(
    canvas: HTMLCanvasElement,
    base64: string,
    dataUrl: string,
    overrideTask?: InspectTask
  ) {
    const targetTask = overrideTask || inspectTask;
    setInspecting(true);
    try {
      frozenCanvasRef.current = canvas;
      setFrozenUrl(dataUrl);
      setCameraPhase('frozen');
      const res = await api.post<VisionInspectResult>(
        '/vision/inspect',
        {
          image_base64: base64,
          mime_type: 'image/jpeg',
          task: targetTask,
          question: inspectQuestion.trim() || undefined,
          language,
        },
        { timeout: 35_000, noRetry: true }
      );
      setInspectResult(res);
      setLastEngineUsed(res.provider || null);
    } catch (err: any) {
      toast.error(err?.message || 'AI Vision inspection failed');
    } finally {
      setInspecting(false);
    }
  }

  function handleRunAiLabClick(overrideTask?: InspectTask) {
    if (overrideTask) setInspectTask(overrideTask);
    if (cameraPhase === 'frozen' && frozenCanvasRef.current && frozenUrl) {
      const base64 = frozenUrl.replace(/^data:image\/\w+;base64,/, '');
      void runAiLabInspection(frozenCanvasRef.current, base64, frozenUrl, overrideTask);
      return;
    }
    if (videoRef.current && cameraPhase === 'live') {
      const frame = captureFrameAsJpeg(videoRef.current, 1080, 0.84);
      void runAiLabInspection(frame.canvas, frame.base64, frame.dataUrl, overrideTask);
      return;
    }
    toast.info(t('vision.captureFirstHint'));
  }

  function handleSendInspectedItemsToPos() {
    const matched = (inspectResult?.matched_items || []).filter((it) => it.matched_product_id && it.count > 0);
    if (matched.length === 0) {
      toast.error(t('vision.noMatchedForPos'));
      return;
    }
    try {
      sessionStorage.setItem(
        VISION_POS_HANDOFF_KEY,
        JSON.stringify(matched.map((m) => ({ product_id: m.matched_product_id, quantity: m.count })))
      );
      toast.success(t('vision.sentToPos', { count: matched.reduce((s, m) => s + m.count, 0) }));
      navigate('/pos');
    } catch {
      toast.error('Could not transfer items to POS');
    }
  }

  function runFrameAnalysis(source: HTMLVideoElement | HTMLImageElement) {
    const frame = captureFrameAsJpeg(source, 1080, 0.84);
    if (counterMode === 'ai_inspect') {
      void runAiLabInspection(frame.canvas, frame.base64, frame.dataUrl);
      return;
    }
    analyzeCanvasFrame(frame.canvas, frame.base64, frame.dataUrl);
  }

  function handleReanalyzeFrozen() {
    if (!frozenCanvasRef.current || !frozenUrl) return;
    const base64 = frozenUrl.replace(/^data:image\/\w+;base64,/, '');
    if (counterMode === 'ai_inspect') {
      void runAiLabInspection(frozenCanvasRef.current, base64, frozenUrl);
      return;
    }
    setSessionItems([]);
    analyzeCanvasFrame(frozenCanvasRef.current, base64, frozenUrl);
  }

  function handleCaptureClick() {
    if (!videoRef.current || cameraPhase !== 'live') return;
    runFrameAnalysis(videoRef.current);
  }

  function handlePhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        runFrameAnalysis(img);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  // Save a learned visual fingerprint (1024-dim MobileNetV3 vector) for a catalog product
  async function saveVisualSignature(productId: number, embedding: number[], thumbnailUrl: string | null, label?: string) {
    const prod = products.find((p) => p.id === productId);
    if (!prod) throw new Error('Product not found');

    if (productId < 0) {
      const localId = generateUuid();
      const entry: VisualSignatureEntry = {
        id: localId,
        product_id: productId,
        product_name: prod.name,
        category_id: prod.category_id ?? null,
        category_name: prod.category_name ?? null,
        embedding,
        thumbnail_url: thumbnailUrl,
        label: label || prod.name,
        created_at: new Date().toISOString(),
      };
      setSignatures((prev) => [entry, ...prev]);
      await db.visualSignatures.put({
        id: localId,
        server_id: null,
        product_id: entry.product_id,
        product_name: entry.product_name,
        category_id: entry.category_id,
        category_name: entry.category_name,
        embedding: entry.embedding,
        thumbnail_url: entry.thumbnail_url,
        label: entry.label,
        created_at: entry.created_at || new Date().toISOString(),
      });
      return entry;
    }

    try {
      const res = await api.post<{ signature: any }>(
        '/vision/signatures',
        {
          product_id: productId,
          embedding,
          thumbnail_url: thumbnailUrl,
          label: label || prod.name,
        },
        { timeout: 10000 }
      );
      const saved = res?.signature;
      const entry: VisualSignatureEntry = {
        id: String(saved?.id ?? generateUuid()),
        product_id: productId,
        product_name: prod.name,
        category_id: prod.category_id ?? null,
        category_name: prod.category_name ?? null,
        embedding,
        thumbnail_url: thumbnailUrl,
        label: prod.name,
        created_at: saved?.created_at || new Date().toISOString(),
      };
      setSignatures((prev) => [entry, ...prev]);
      await db.visualSignatures
        .put({
          id: entry.id,
          server_id: Number(saved?.id) || null,
          product_id: entry.product_id,
          product_name: entry.product_name,
          category_id: entry.category_id,
          category_name: entry.category_name,
          embedding: entry.embedding,
          thumbnail_url: entry.thumbnail_url,
          label: entry.label,
          created_at: entry.created_at || new Date().toISOString(),
        })
        .catch(() => {});
      return entry;
    } catch (err) {
      if (!shouldFallBackOffline(err)) throw err;
      const localId = generateUuid();
      const entry: VisualSignatureEntry = {
        id: localId,
        product_id: productId,
        product_name: prod.name,
        category_id: prod.category_id ?? null,
        category_name: prod.category_name ?? null,
        embedding,
        thumbnail_url: thumbnailUrl,
        label: prod.name,
        created_at: new Date().toISOString(),
      };
      setSignatures((prev) => [entry, ...prev]);
      await db.visualSignatures.put({
        id: localId,
        server_id: null,
        product_id: entry.product_id,
        product_name: entry.product_name,
        category_id: entry.category_id,
        category_name: entry.category_name,
        embedding: entry.embedding,
        thumbnail_url: entry.thumbnail_url,
        label: entry.label,
        created_at: entry.created_at || new Date().toISOString(),
      });
      return entry;
    }
  }

  /** Capture a visual angle of the selected product in Teach AI mode. */
  async function handleTeachCapture(source: HTMLVideoElement | HTMLImageElement) {
    if (!teachProductId) {
      toast.error(t('vision.selectProductToTeach'));
      return;
    }
    setTeaching(true);
    try {
      if (!neuralVision.getStatus().hasEmbedder) {
        await neuralVision.init((s) => setNeuralStatus(s));
      }
      if (!neuralVision.getStatus().hasEmbedder) {
        toast.error(t('vision.neuralEngineUnavailable'));
        return;
      }

      const frame = captureFrameAsJpeg(source, 720, 0.84);
      // Focus tightly on the center 72% where the user holds the product inside the teach reticle
      const focusBox = { x: 0.14, y: 0.14, w: 0.72, h: 0.72 };
      const emb = neuralVision.computeEmbedding(frame.canvas, focusBox);
      if (!emb || emb.length === 0) {
        toast.error(t('vision.teachCaptureFailed'));
        return;
      }
      const thumb = cropThumbnail(frame.canvas, focusBox, 160);
      const prod = products.find((p) => p.id === teachProductId);
      await saveVisualSignature(teachProductId, emb, thumb, prod?.name);
      navigator.vibrate?.(35);
      toast.success(t('vision.teachSaved', { name: prod?.name || 'Product' }));
    } catch (err: any) {
      toast.error(err?.message || t('vision.teachCaptureFailed'));
    } finally {
      setTeaching(false);
    }
  }

  function handleTeachPhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => handleTeachCapture(img);
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  async function handleDeleteSignature(sig: VisualSignatureEntry) {
    setSignatures((prev) => prev.filter((s) => s.id !== sig.id));
    await db.visualSignatures.delete(sig.id).catch(() => {});
    if (/^\d+$/.test(sig.id)) {
      await api.del(`/vision/signatures/${sig.id}`, { timeout: 6000 }).catch(() => {});
    }
    toast.success(t('vision.signatureDeleted'));
  }

  /** 1-tap "Remember This Look" right inside a detected counter item card! */
  async function handleRememberDetectionLook(item: VisualDetectionItem) {
    if (!item.matched_product_id) return;
    setSavingLookId(item.detection_id);
    try {
      let emb = item.embedding || null;
      if (!emb && frozenCanvasRef.current) {
        if (!neuralVision.getStatus().hasEmbedder) {
          await neuralVision.init((s) => setNeuralStatus(s));
        }
        emb = neuralVision.computeEmbedding(frozenCanvasRef.current, item.bbox);
      }
      if (!emb || emb.length === 0) {
        toast.error(t('vision.neuralEngineUnavailable'));
        return;
      }
      const thumb =
        item.thumbnail_url || (frozenCanvasRef.current ? cropThumbnail(frozenCanvasRef.current, item.bbox, 160) : null);
      await saveVisualSignature(item.matched_product_id, emb, thumb, item.matched_product_name || item.label);
      toast.success(t('vision.teachSaved', { name: item.matched_product_name || item.label }));
    } catch (err: any) {
      toast.error(err?.message || t('vision.teachCaptureFailed'));
    } finally {
      setSavingLookId(null);
    }
  }

  /** Admin: save & test optional per-store Gemini / Groq Cloud AI Vision keys */
  async function handleSaveCloudKeys(e: React.FormEvent) {
    e.preventDefault();
    if (!geminiInput.trim() && !groqInput.trim()) return;
    setSavingKeys(true);
    try {
      const payload: Record<string, any> = { test: true };
      if (geminiInput.trim()) payload.gemini_api_key = geminiInput.trim();
      if (groqInput.trim()) payload.groq_api_key = groqInput.trim();
      await api.put('/vision/config', payload, { timeout: 15000 });
      setGeminiInput('');
      setGroqInput('');
      await loadCatalogAndMemory();
      toast.success(t('vision.cloudKeysSaved'));
    } catch (err: any) {
      toast.error(err?.message || 'Could not validate API key');
    } finally {
      setSavingKeys(false);
    }
  }

  async function handleClearCloudKey(which: 'gemini' | 'groq') {
    setSavingKeys(true);
    try {
      await api.put(
        '/vision/config',
        which === 'gemini' ? { gemini_api_key: '' } : { groq_api_key: '' },
        { timeout: 10000 }
      );
      await loadCatalogAndMemory();
      toast.success(t('vision.cloudKeyCleared'));
    } catch (err: any) {
      toast.error(err?.message || 'Failed to clear API key');
    } finally {
      setSavingKeys(false);
    }
  }

  /** Tap-to-count directly on the frozen photo: adds a numbered pin (+1) to the selected product group! */
  function handleImageTap(e: React.MouseEvent<HTMLDivElement>) {
    if (cameraPhase !== 'frozen') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));

    const targetId = selectedId || sessionItems[0]?.detection_id;
    if (!targetId) {
      const id = `manual-${Date.now()}`;
      setSessionItems([
        {
          detection_id: id,
          label: t('vision.manualItemLabel'),
          count: 1,
          confidence: 1,
          unit: 'pcs',
          matched_product_id: null,
          matched_product_name: null,
          current_stock: null,
          price: 0,
          cost: 0,
          category_id: categories[0]?.id ?? null,
          category_name: categories[0]?.name || 'General',
          bbox: null,
          pins: [{ id: `pin-${Date.now()}`, x, y }],
          thumbnail_url: frozenCanvasRef.current ? cropThumbnail(frozenCanvasRef.current, null) : null,
          source: 'manual',
          create_if_new: false,
        },
      ]);
      setSelectedId(id);
      return;
    }

    setSessionItems((prev) =>
      prev.map((item) =>
        item.detection_id === targetId
          ? {
              ...item,
              count: item.count + 1,
              pins: [...item.pins, { id: `pin-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, x, y }],
            }
          : item
      )
    );
  }

  function removePin(detectionId: string, pinId: string, e: React.MouseEvent) {
    e.stopPropagation();
    setSessionItems((prev) =>
      prev.map((item) =>
        item.detection_id === detectionId
          ? {
              ...item,
              count: Math.max(0, item.count - 1),
              pins: item.pins.filter((p) => p.id !== pinId),
            }
          : item
      )
    );
  }

  function updateItem(detectionId: string, patch: Partial<VisualDetectionItem>) {
    setSessionItems((prev) => prev.map((it) => (it.detection_id === detectionId ? { ...it, ...patch } : it)));
  }

  function linkProduct(detectionId: string, productIdStr: string) {
    if (!productIdStr) {
      updateItem(detectionId, {
        matched_product_id: null,
        matched_product_name: null,
        current_stock: null,
      });
      return;
    }
    const prod = products.find((p) => String(p.id) === productIdStr);
    if (!prod) return;
    updateItem(detectionId, {
      matched_product_id: prod.id,
      matched_product_name: prod.name,
      label: prod.name,
      current_stock: Number(prod.stock_quantity),
      price: Number(prod.price),
      cost: Number(prod.cost),
      unit: prod.unit || 'pcs',
      category_id: prod.category_id ?? null,
      category_name: prod.category_name || categories[0]?.name || 'General',
      create_if_new: false,
    });
  }

  function addManualRow() {
    const id = `manual-${Date.now()}`;
    setSessionItems((prev) => [
      {
        detection_id: id,
        label: t('vision.newProductPlaceholder'),
        count: 1,
        confidence: 1,
        unit: 'pcs',
        matched_product_id: null,
        matched_product_name: null,
        current_stock: null,
        price: 0,
        cost: 0,
        category_id: categories[0]?.id ?? null,
        category_name: categories[0]?.name || 'General',
        bbox: null,
        pins: [],
        thumbnail_url: frozenCanvasRef.current ? cropThumbnail(frozenCanvasRef.current, null) : null,
        source: 'manual',
        create_if_new: true,
      },
      ...prev,
    ]);
    setSelectedId(id);
  }

  /** Hand recognized catalog items straight to POS cart! */
  function handleSendToPosCart() {
    const matched = sessionItems.filter((it) => it.matched_product_id && it.count > 0);
    if (matched.length === 0) {
      toast.error(t('vision.noMatchedForPos'));
      return;
    }
    try {
      sessionStorage.setItem(
        VISION_POS_HANDOFF_KEY,
        JSON.stringify(
          matched.map((m) => ({
            product_id: m.matched_product_id,
            quantity: m.count,
          }))
        )
      );
      toast.success(t('vision.sentToPos', { count: matched.reduce((s, m) => s + m.count, 0) }));
      navigate('/pos');
    } catch {
      toast.error('Could not transfer items to POS');
    }
  }

  const totals = useMemo(() => {
    const units = sessionItems.reduce((s, it) => s + Math.max(0, it.count), 0);
    const matched = sessionItems.filter((it) => it.matched_product_id != null).length;
    const toCreate = sessionItems.filter((it) => !it.matched_product_id && it.create_if_new).length;
    const estValue = sessionItems.reduce((s, it) => s + Math.max(0, it.count) * (Number(it.price) || 0), 0);
    return { units, matched, toCreate, groups: sessionItems.length, estValue };
  }, [sessionItems]);

  const sigCountByProduct = useMemo(() => {
    const map = new Map<number, number>();
    for (const s of signatures) {
      map.set(s.product_id, (map.get(s.product_id) || 0) + 1);
    }
    return map;
  }, [signatures]);

  const trainedProductsCount = sigCountByProduct.size;

  const filteredTeachProducts = useMemo(() => {
    const q = teachSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.barcode || '').toLowerCase().includes(q) ||
        (p.category_name || '').toLowerCase().includes(q)
    );
  }, [products, teachSearch]);

  const selectedTeachProduct = useMemo(
    () => products.find((p) => p.id === teachProductId) || null,
    [products, teachProductId]
  );

  const selectedProductSignatures = useMemo(
    () => signatures.filter((s) => s.product_id === teachProductId),
    [signatures, teachProductId]
  );

  async function handleApplySession() {
    const actionable = sessionItems.filter((it) => it.matched_product_id || it.create_if_new);
    if (actionable.length === 0) {
      toast.error(t('vision.noActionableItems'));
      return;
    }

    setApplying(true);
    try {
      try {
        const res = await api.post<{
          ok: boolean;
          stock_updated: number;
          categories_updated: number;
          products_created: number;
        }>(
          '/vision/apply',
          {
            mode: applyMode,
            note: 'Visual camera stocktake',
            items: actionable.map((it) => ({
              matched_product_id: it.matched_product_id,
              create_if_new: Boolean(it.create_if_new && !it.matched_product_id),
              label: it.label,
              count: it.count,
              price: it.price,
              cost: it.cost,
              unit: it.unit,
              barcode: it.barcode || null,
              category_id: it.category_id,
              category_name: it.category_name,
              image_url: it.thumbnail_url || null,
              local_id: `vis-${it.detection_id}-${Date.now()}`,
            })),
          },
          { timeout: 12000 }
        );

        toast.success(
          t('vision.appliedSuccess', {
            updated: res.stock_updated,
            created: res.products_created,
            categorized: res.categories_updated,
          })
        );
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        let updated = 0;
        let created = 0;
        for (const it of actionable) {
          if (it.matched_product_id) {
            if (applyMode === 'categorize_only') {
              const existing = await db.products.get(it.matched_product_id);
              if (existing && (it.category_id || it.category_name)) {
                await saveOfflineProduct({
                  ...existing,
                  category_id: it.category_id ?? null,
                  category_name: it.category_name ?? null,
                  stock_quantity: undefined,
                });
                updated++;
              }
            } else {
              const cur = Number(it.current_stock ?? 0);
              const delta = applyMode === 'set_stock' ? it.count - cur : it.count;
              if (delta !== 0) {
                await adjustOfflineStock(
                  it.matched_product_id,
                  delta,
                  applyMode === 'add_stock' ? 'Visual camera restock (offline)' : 'Visual camera stocktake (offline)',
                  applyMode === 'add_stock' ? 'restock' : 'adjustment'
                );
                updated++;
              }
            }
          } else if (it.create_if_new) {
            await saveOfflineProduct({
              name: it.label,
              price: it.price,
              min_price: it.price,
              cost: it.cost,
              stock_quantity: it.count,
              unit: it.unit || 'pcs',
              barcode: it.barcode || null,
              category_id: it.category_id,
              category_name: it.category_name,
              image_url: it.thumbnail_url || null,
              low_stock_threshold: 5,
            });
            created++;
          }
        }
        toast.success(t('vision.appliedOffline', { updated, created }));
      }

      setSessionItems([]);
      setSelectedId(null);
      await loadCatalogAndMemory();
    } catch (err: any) {
      toast.error(err?.message || 'Could not apply visual session');
    } finally {
      setApplying(false);
    }
  }

  function renderSourceBadge(item: VisualDetectionItem) {
    if (item.source === 'cloud_ai') {
      return (
        <span className="badge-success">
          <Sparkles size={10} /> {t('vision.sourceCloud')}
        </span>
      );
    }
    if (item.source === 'visual_memory') {
      return (
        <span className="badge-success">
          <Brain size={10} /> {t('vision.sourceMemory')}
          {item.similarity ? ` ${Math.round(item.similarity * 100)}%` : ''}
        </span>
      );
    }
    if (item.source === 'barcode') {
      return (
        <span className="badge-info">
          <ScanLine size={10} /> {t('vision.sourceBarcode')}
        </span>
      );
    }
    if (item.source === 'neural_ai') {
      return (
        <span className="badge-info">
          <ScanEye size={10} /> {t('vision.sourceNeural')}
        </span>
      );
    }
    return <span className="badge-neutral">{t('vision.sourceManual')}</span>;
  }

  return (
    <div className="space-y-4 max-w-6xl pb-10">
      {/* Header + Engine Status Pills */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="space-y-1">
          <h1 className="font-display font-extrabold text-xl sm:text-2xl flex items-center gap-2 flex-wrap">
            <span>{t('vision.title')}</span>

            {/* Neural AI Status Pill */}
            <span
              className={
                neuralStatus === 'ready'
                  ? 'badge-success'
                  : neuralStatus === 'loading_detector' || neuralStatus === 'loading_models'
                    ? 'badge-warning'
                    : neuralStatus === 'degraded'
                      ? 'badge-info'
                      : 'badge-neutral'
              }
              data-testid="vision-neural-status"
            >
              {neuralStatus === 'loading_detector' || neuralStatus === 'loading_models' ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <Brain size={11} />
              )}
              {neuralStatus === 'ready'
                ? t('vision.neuralReady')
                : neuralStatus === 'loading_detector' || neuralStatus === 'loading_models'
                  ? t('vision.neuralLoading')
                  : t('vision.engineLocal')}
            </span>

            {/* Visual Memory Pill */}
            <button
              type="button"
              onClick={() => {
                setCounterMode('teach');
                if (cameraPhase === 'frozen') startCamera();
              }}
              className="badge-neutral hover:opacity-80 transition cursor-pointer"
              title={t('vision.teachSubtitle')}
            >
              <Layers size={11} /> {t('vision.memoryBadge', { count: trainedProductsCount })}
            </button>

            {/* Cloud AI Vision Pill / Admin Setup Trigger */}
            {capabilities.cloud_ai_ready ? (
              <button
                type="button"
                onClick={() => isAdmin && setShowAiConfig((v) => !v)}
                className="badge-success cursor-pointer"
              >
                <Sparkles size={11} /> {t('vision.engineCloud')}
              </button>
            ) : isAdmin ? (
              <button
                type="button"
                onClick={() => setShowAiConfig((v) => !v)}
                className="badge-info hover:opacity-85 transition cursor-pointer"
                data-testid="vision-cloud-setup-btn"
              >
                <KeyRound size={11} /> {t('vision.cloudBoostBtn')}
              </button>
            ) : null}
          </h1>
          <p className="text-xs text-stone-500 dark:text-stone-400">{t('vision.subtitle')}</p>
        </div>

        {/* 6 Mode Switcher Pills */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => selectMode('ai_inspect')}
            className={counterMode === 'ai_inspect' ? 'chip-on' : 'chip-off'}
            data-testid="vision-mode-ai-lab"
          >
            <Wand2 size={14} /> {t('vision.modeAiLab')}
          </button>
          <button
            type="button"
            onClick={() => selectMode('digitize')}
            className={counterMode === 'digitize' ? 'chip-on' : 'chip-off'}
            data-testid="vision-mode-digitize"
          >
            <Sparkles size={14} /> {t('vision.modeDigitize')}
          </button>
          <button
            type="button"
            onClick={() => selectMode('receipt')}
            className={counterMode === 'receipt' ? 'chip-on' : 'chip-off'}
            data-testid="vision-mode-receipt"
          >
            <ReceiptText size={14} /> {t('vision.modeReceipt')}
          </button>
          <button
            type="button"
            onClick={() => selectMode('visual')}
            className={counterMode === 'visual' ? 'chip-on' : 'chip-off'}
            data-testid="vision-mode-visual"
          >
            <ScanEye size={14} /> {t('vision.modeVisual')}
          </button>
          <button
            type="button"
            onClick={() => selectMode('teach')}
            className={counterMode === 'teach' ? 'chip-on' : 'chip-off'}
            data-testid="vision-mode-teach"
          >
            <Brain size={14} /> {t('vision.modeTeach')}
          </button>
          <button
            type="button"
            onClick={() => selectMode('barcode_tally')}
            className={counterMode === 'barcode_tally' ? 'chip-on' : 'chip-off'}
            data-testid="vision-mode-barcode"
          >
            <ScanLine size={14} /> {t('vision.modeBarcode')}
          </button>
        </div>
      </div>

      {/* Admin Collapsible Cloud AI Vision Boost Panel */}
      {isAdmin && showAiConfig && (
        <div className="card p-4 sm:p-5 space-y-3" data-testid="vision-cloud-config-panel">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display font-bold text-sm flex items-center gap-2">
                <Sparkles size={15} className="text-emerald-600" />
                {t('vision.cloudBoostTitle')}
              </h2>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">{t('vision.cloudBoostDesc')}</p>
            </div>
            <button
              type="button"
              onClick={() => setShowAiConfig(false)}
              className="btn-icon !w-8 !h-8"
              aria-label="Close"
            >
              <X size={14} />
            </button>
          </div>

          {Array.isArray(capabilities.vision_providers) && capabilities.vision_providers.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold text-stone-600 dark:text-stone-300">{t('vision.aiProvidersActive')}</div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                {capabilities.vision_providers.map((vp) => (
                  <div
                    key={vp.id}
                    className="px-2.5 py-1.5 rounded-xl bg-stone-50 dark:bg-stone-800/80 border border-stone-200/70 dark:border-stone-700/70 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold truncate">{vp.name.split(' ')[0]}</span>
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          vp.configured ? 'bg-emerald-500' : 'bg-stone-300 dark:bg-stone-600'
                        }`}
                      />
                    </div>
                    <div className="text-[10px] text-stone-400">
                      {vp.keys} key(s) · {vp.models}m
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={handleSaveCloudKeys} className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="inset-well space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold">Google Gemini Vision</span>
                {capabilities.store_gemini_masked ? (
                  <div className="flex items-center gap-1.5">
                    <span className="badge-success">{capabilities.store_gemini_masked}</span>
                    <button
                      type="button"
                      disabled={savingKeys}
                      onClick={() => handleClearCloudKey('gemini')}
                      className="text-[11px] text-rose-600 hover:underline"
                    >
                      {t('common.remove')}
                    </button>
                  </div>
                ) : capabilities.gemini_configured ? (
                  <span className="badge-success">Server Key Active</span>
                ) : (
                  <span className="badge-neutral">Optional</span>
                )}
              </div>
              <input
                type="password"
                value={geminiInput}
                onChange={(e) => setGeminiInput(e.target.value)}
                placeholder="AIzaSy... (Google AI Studio key)"
                className="input !py-2 text-xs"
                autoComplete="off"
              />
            </div>

            <div className="inset-well space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold">Groq Llama 4 Vision</span>
                {capabilities.store_groq_masked ? (
                  <div className="flex items-center gap-1.5">
                    <span className="badge-success">{capabilities.store_groq_masked}</span>
                    <button
                      type="button"
                      disabled={savingKeys}
                      onClick={() => handleClearCloudKey('groq')}
                      className="text-[11px] text-rose-600 hover:underline"
                    >
                      {t('common.remove')}
                    </button>
                  </div>
                ) : capabilities.groq_configured ? (
                  <span className="badge-success">Server Key Active</span>
                ) : (
                  <span className="badge-neutral">Optional</span>
                )}
              </div>
              <input
                type="password"
                value={groqInput}
                onChange={(e) => setGroqInput(e.target.value)}
                placeholder="gsk_... (Groq Cloud key)"
                className="input !py-2 text-xs"
                autoComplete="off"
              />
            </div>

            <div className="md:col-span-2 flex items-center justify-between gap-2 flex-wrap">
              <div className="space-y-0.5">
                <div className="text-[11px] text-stone-500 dark:text-stone-400">{t('vision.multiKeyHint')}</div>
                <div className="text-[11px] text-stone-400">{t('vision.cloudKeyPrivacyNote')}</div>
              </div>
              <button
                type="submit"
                disabled={savingKeys || (!geminiInput.trim() && !groqInput.trim())}
                className="btn-primary !py-2 !min-h-[38px] text-xs"
              >
                {savingKeys ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                <span>{t('vision.testAndSaveKeys')}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Embedded Ultra-Fast Product Digitalizer */}
      {counterMode === 'digitize' && (
        <ProductDigitalizer
          embedded
          onSaved={() => {
            loadCatalogAndMemory();
          }}
        />
      )}

      {/* Embedded Smart Receipt & Invoice Scanner */}
      {counterMode === 'receipt' && (
        <ReceiptScanner
          embedded
          onCommitted={() => {
            loadCatalogAndMemory();
          }}
        />
      )}

      {/* Main 2-Column Split: Live AR Camera Viewfinder + Right Panel (Session Tally OR Teach AI Studio) */}
      {counterMode !== 'digitize' && counterMode !== 'receipt' && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT: Live AR Camera / Frozen Annotated Frame */}
        <div className="lg:col-span-7 card p-3 sm:p-4 space-y-3">
          <div
            onClick={handleImageTap}
            className={`relative w-full aspect-[4/3] sm:aspect-[16/11] rounded-2xl overflow-hidden bg-stone-950 select-none ${
              cameraPhase === 'frozen' ? 'cursor-crosshair' : ''
            }`}
          >
            {/* Live Video Stream */}
            <video
              ref={videoRef}
              playsInline
              muted
              className={`absolute inset-0 w-full h-full object-cover ${cameraPhase === 'frozen' ? 'hidden' : 'block'}`}
            />

            {/* Real-Time MediaPipe AR Bounding Box Canvas */}
            <canvas
              ref={arCanvasRef}
              className={`pointer-events-none absolute inset-0 w-full h-full z-[4] ${
                cameraPhase === 'live' && counterMode === 'visual' && liveArEnabled ? 'block' : 'hidden'
              }`}
            />

            {/* Frozen Captured Snapshot with Bounding Boxes + Tap-to-Count Pins */}
            {cameraPhase === 'frozen' && frozenUrl && (
              <>
                <img src={frozenUrl} alt="Captured shelf frame" className="absolute inset-0 w-full h-full object-contain bg-stone-950" />
                {sessionItems.map((item, idx) => {
                  const color = BOX_COLORS[idx % BOX_COLORS.length];
                  const isSel = item.detection_id === selectedId;
                  return (
                    <React.Fragment key={item.detection_id}>
                      {item.bbox && (
                        <div
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedId(item.detection_id);
                          }}
                          style={{
                            left: `${item.bbox.x * 100}%`,
                            top: `${item.bbox.y * 100}%`,
                            width: `${item.bbox.w * 100}%`,
                            height: `${item.bbox.h * 100}%`,
                            borderColor: color,
                            backgroundColor: isSel ? `${color}22` : 'transparent',
                          }}
                          className="absolute border-2 rounded-xl transition cursor-pointer z-[5]"
                        >
                          <span
                            style={{ backgroundColor: color }}
                            className="absolute -top-5 left-0 px-2 py-0.5 rounded-full text-[10px] font-bold text-white shadow whitespace-nowrap max-w-[190px] truncate"
                          >
                            {item.label} × {item.count}
                          </span>
                        </div>
                      )}
                      {item.pins.map((pin, pIdx) => (
                        <button
                          key={pin.id}
                          type="button"
                          onClick={(e) => removePin(item.detection_id, pin.id, e)}
                          title="Tap pin to remove (-1)"
                          style={{
                            left: `${pin.x * 100}%`,
                            top: `${pin.y * 100}%`,
                            backgroundColor: color,
                          }}
                          className="absolute z-[6] -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full text-white text-[10px] font-extrabold shadow-md ring-2 ring-white flex items-center justify-center hover:scale-110 transition"
                        >
                          {pIdx + 1}
                        </button>
                      ))}
                    </React.Fragment>
                  );
                })}
              </>
            )}

            {/* Mode-Specific Live Reticle */}
            {cameraPhase === 'live' && (
              <div
                className={`pointer-events-none absolute z-[3] rounded-2xl border ${
                  counterMode === 'teach'
                    ? 'inset-[14%] border-emerald-400/70 shadow-[0_0_0_9999px_rgba(12,10,9,0.42)]'
                    : 'inset-4 sm:inset-8 border-white/20'
                }`}
              >
                <span className="absolute top-0 left-0 w-6 h-6 border-t-2 border-l-2 border-white rounded-tl-xl" />
                <span className="absolute top-0 right-0 w-6 h-6 border-t-2 border-r-2 border-white rounded-tr-xl" />
                <span className="absolute bottom-0 left-0 w-6 h-6 border-b-2 border-l-2 border-white rounded-bl-xl" />
                <span className="absolute bottom-0 right-0 w-6 h-6 border-b-2 border-r-2 border-white rounded-br-xl" />
                {counterMode === 'barcode_tally' && (
                  <div className="absolute inset-x-8 top-1/2 h-0.5 bg-emerald-400/85 shadow-[0_0_12px_#34d399]" />
                )}
              </div>
            )}

            {/* Top Floating HUD */}
            <div className="absolute top-3 inset-x-3 flex items-center justify-between gap-2 z-10">
              <div className="flex items-center gap-1.5 flex-wrap">
                <div className="rounded-full px-3 py-1.5 text-[11px] font-semibold bg-stone-950/80 text-white border border-white/15 backdrop-blur-md shadow-sm flex items-center gap-1.5">
                  {cameraPhase === 'frozen' ? (
                    <>
                      <Crosshair size={12} className="text-emerald-400" />
                      <span>{t('vision.tapToPinHint')}</span>
                    </>
                  ) : counterMode === 'teach' ? (
                    <>
                      <Brain size={12} className="text-emerald-400" />
                      <span>
                        {selectedTeachProduct
                          ? t('vision.teachFrameProduct', { name: selectedTeachProduct.name })
                          : t('vision.selectProductToTeach')}
                      </span>
                    </>
                  ) : counterMode === 'barcode_tally' ? (
                    <>
                      <ScanLine size={12} className="text-emerald-400 animate-pulse" />
                      <span>{t('vision.barcodeAutoScanning')}</span>
                    </>
                  ) : (
                    <>
                      <Camera size={12} className="text-white/80" />
                      <span>{t('vision.pointAtProducts')}</span>
                    </>
                  )}
                </div>

                {/* Live AR Real-Time Object Counter Pill */}
                {cameraPhase === 'live' && counterMode === 'visual' && liveArEnabled && liveDetections.length > 0 && (
                  <div className="rounded-full px-2.5 py-1 text-[11px] font-extrabold bg-emerald-600/95 text-white shadow-sm tabular-nums flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                    {t('vision.liveDetectedCount', { count: liveDetections.length })}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {cameraPhase === 'live' && counterMode === 'visual' && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLiveArEnabled((v) => !v);
                    }}
                    className="btn-icon !w-9 !h-9 glass"
                    title={liveArEnabled ? t('vision.liveArOn') : t('vision.liveArOff')}
                    aria-label="Toggle live AR overlay"
                  >
                    {liveArEnabled ? <Eye size={15} className="text-emerald-600" /> : <EyeOff size={15} />}
                  </button>
                )}
                {cameraPhase === 'live' && torchAvailable && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleTorch();
                    }}
                    className="btn-icon !w-9 !h-9 glass"
                    aria-label="Toggle flashlight"
                  >
                    {torchOn ? <Zap size={15} className="text-amber-500" /> : <ZapOff size={15} />}
                  </button>
                )}
                {cameraPhase === 'live' && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'));
                    }}
                    className="btn-icon !w-9 !h-9 glass"
                    aria-label="Switch camera"
                  >
                    <SwitchCamera size={15} />
                  </button>
                )}
              </div>
            </div>

            {/* Analyzing / Teaching / Inspecting overlay */}
            {(analyzing || teaching || inspecting) && (
              <div className="absolute inset-0 z-20 bg-stone-950/65 flex flex-col items-center justify-center gap-2 text-white">
                <Loader2 size={28} className="animate-spin" />
                <span className="text-xs font-semibold">
                  {teaching ? t('vision.teachingProduct') : inspecting ? t('vision.inspecting') : t('vision.analyzing')}
                </span>
              </div>
            )}

            {/* Starting / Denied / Unavailable fallback */}
            {(cameraPhase === 'starting' || cameraPhase === 'denied' || cameraPhase === 'unavailable') && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center text-white bg-stone-900/95">
                {cameraPhase === 'starting' ? (
                  <>
                    <Loader2 size={24} className="animate-spin mb-2" />
                    <div className="text-xs font-semibold">{t('vision.startingCamera')}</div>
                  </>
                ) : (
                  <>
                    <CameraOff size={28} className="text-stone-400 mb-2" />
                    <div className="text-sm font-bold mb-1">
                      {cameraPhase === 'denied' ? t('vision.cameraDenied') : t('vision.cameraUnavailable')}
                    </div>
                    <p className="text-xs text-stone-400 max-w-xs mb-4">{t('vision.uploadFallbackHint')}</p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        (counterMode === 'teach' ? teachFileInputRef : fileInputRef).current?.click();
                      }}
                      className="pill-action"
                    >
                      <Upload size={14} /> {t('vision.uploadPhoto')}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Camera Action Controls */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              {counterMode === 'teach' ? (
                <>
                  <button
                    type="button"
                    disabled={cameraPhase !== 'live' || teaching || !teachProductId}
                    onClick={() => videoRef.current && handleTeachCapture(videoRef.current)}
                    className="btn-primary"
                    data-testid="vision-teach-capture-btn"
                  >
                    {teaching ? <Loader2 size={15} className="animate-spin" /> : <Brain size={15} />}
                    <span>{t('vision.captureTeachAngle')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={teaching || !teachProductId}
                    onClick={() => teachFileInputRef.current?.click()}
                    className="btn-secondary"
                  >
                    <Upload size={14} /> {t('vision.teachFromPhoto')}
                  </button>
                  <input
                    ref={teachFileInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleTeachPhotoUpload}
                    className="hidden"
                  />
                </>
              ) : cameraPhase === 'frozen' ? (
                <>
                  <button type="button" onClick={startCamera} className="btn-primary">
                    <Camera size={15} /> {t('vision.scanNextShelf')}
                  </button>
                  <button
                    type="button"
                    disabled={analyzing}
                    onClick={handleReanalyzeFrozen}
                    className="btn-secondary"
                  >
                    <RefreshCw size={14} /> {t('vision.reanalyze')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={cameraPhase !== 'live' || analyzing || inspecting}
                  onClick={handleCaptureClick}
                  className="btn-primary"
                  data-testid="vision-capture-btn"
                >
                  {counterMode === 'ai_inspect' ? (
                    <>
                      <Wand2 size={15} /> {t('vision.runAiInspect')}
                    </>
                  ) : (
                    <>
                      <ScanEye size={15} /> {t('vision.captureAndCount')}
                    </>
                  )}
                </button>
              )}

              {counterMode !== 'teach' && (
                <>
                  <button
                    type="button"
                    disabled={analyzing}
                    onClick={() => fileInputRef.current?.click()}
                    className="btn-secondary"
                    data-testid="vision-upload-btn"
                  >
                    <Upload size={14} /> {t('vision.uploadPhoto')}
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handlePhotoUpload}
                    className="hidden"
                  />
                </>
              )}
            </div>

            {cameraPhase !== 'live' && cameraPhase !== 'starting' && (
              <button type="button" onClick={startCamera} className="btn-ghost !py-2 !min-h-[36px] text-xs">
                <RefreshCw size={13} /> {t('vision.retryCamera')}
              </button>
            )}
          </div>

          {/* Precision Sensitivity Slider + AI Focus Instruction (Visual Mode) */}
          {counterMode === 'visual' && (
            <div className="space-y-2">
              <div className="inset-well !py-2.5 !px-3.5 flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2 text-xs font-semibold text-stone-700 dark:text-stone-300">
                  <Sliders size={13} className="text-stone-400" />
                  <span>{t('vision.sensitivityLabel')}</span>
                  <span className="badge-neutral tabular-nums">{Math.round(sensitivity * 100)}%</span>
                </div>
                <div className="flex items-center gap-2 flex-1 min-w-[160px] max-w-xs">
                  <span className="text-[10px] text-stone-400">{t('vision.moreItems')}</span>
                  <input
                    type="range"
                    min={0.16}
                    max={0.68}
                    step={0.02}
                    value={sensitivity}
                    onChange={(e) => setSensitivity(Number(e.target.value))}
                    className="flex-1 accent-stone-900 dark:accent-stone-100 cursor-pointer"
                  />
                  <span className="text-[10px] text-stone-400">{t('vision.stricter')}</span>
                </div>
              </div>
              <input
                type="text"
                value={promptHint}
                onChange={(e) => setPromptHint(e.target.value)}
                placeholder={t('vision.focusHintPlaceholder')}
                maxLength={200}
                className="input !py-2 text-xs"
              />
            </div>
          )}

          {sceneSummary && counterMode !== 'teach' && (
            <div className="inset-well flex items-start justify-between gap-2 text-xs">
              <div className="space-y-0.5">
                <div className="font-semibold text-ink-900 dark:text-ink-50">{sceneSummary}</div>
                <div className="text-[11px] text-stone-400">{lastEngineUsed || capabilities.provider}</div>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT: AI Vision Lab OR Teach AI Studio OR Session Counting Tray */}
        {counterMode === 'ai_inspect' ? (
          <div className="lg:col-span-5 card p-4 sm:p-5 space-y-4" data-testid="vision-ai-lab-panel">
            <div>
              <h2 className="font-display font-bold text-sm sm:text-base flex items-center gap-2">
                <Wand2 size={16} className="text-indigo-600" />
                {t('vision.aiLabTitle')}
              </h2>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">{t('vision.aiLabSubtitle')}</p>
            </div>

            {!capabilities.cloud_ai_ready && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 p-3 text-xs text-amber-800 dark:text-amber-200 space-y-2">
                <p className="leading-relaxed">{t('vision.noCloudKeysLab')}</p>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowAiConfig(true)}
                    className="pill-action !py-1.5 !px-3 text-[11px]"
                  >
                    <KeyRound size={12} /> {t('vision.cloudBoostBtn')}
                  </button>
                )}
              </div>
            )}

            {/* 5 One-Tap AI Vision Missions */}
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['shelf_audit', t('vision.taskShelfAudit')],
                  ['price_check', t('vision.taskPriceCheck')],
                  ['expiry_damage', t('vision.taskExpiryDamage')],
                  ['visual_checkout', t('vision.taskVisualCheckout')],
                  ['ask_ai', t('vision.taskAskAi')],
                ] as const
              ).map(([taskKey, label]) => (
                <button
                  key={taskKey}
                  type="button"
                  onClick={() => setInspectTask(taskKey)}
                  className={inspectTask === taskKey ? 'chip-on text-xs' : 'chip-off text-xs'}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Optional Custom Visual Question */}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={inspectQuestion}
                onChange={(e) => setInspectQuestion(e.target.value)}
                placeholder={t('vision.askAiPlaceholder')}
                maxLength={280}
                className="input !py-2 text-xs flex-1 min-w-0"
              />
              <button
                type="button"
                disabled={inspecting || (cameraPhase !== 'live' && cameraPhase !== 'frozen')}
                onClick={() => handleRunAiLabClick()}
                className="pill-action !py-2 !px-3.5 text-xs shrink-0"
                data-testid="vision-ai-lab-run-btn"
              >
                {inspecting ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                <span>{t('vision.runAiInspect')}</span>
              </button>
            </div>

            {/* AI Inspection Report */}
            {!inspectResult ? (
              <div className="inset-well py-10 px-4 text-center space-y-2">
                <Wand2 size={28} className="mx-auto text-stone-300 dark:text-stone-600" />
                <p className="text-xs text-stone-500 leading-relaxed">{t('vision.captureFirstHint')}</p>
              </div>
            ) : (
              <div className="space-y-3 max-h-[480px] overflow-y-auto pr-0.5">
                <div className="inset-well p-3.5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-display font-bold text-sm text-ink-900 dark:text-ink-50">
                        {inspectResult.headline || t('vision.aiLabTitle')}
                      </div>
                      <div className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 mt-0.5">
                        {inspectResult.provider}
                      </div>
                    </div>
                    {inspectResult.score != null && (
                      <div className="px-2.5 py-1 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-center shrink-0">
                        <div className="text-[9px] uppercase opacity-75">{t('vision.healthScore')}</div>
                        <div className="font-display font-extrabold text-sm tabular-nums">{inspectResult.score}/100</div>
                      </div>
                    )}
                  </div>
                  {inspectResult.summary && (
                    <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed">{inspectResult.summary}</p>
                  )}
                </div>

                {/* Price Mismatches */}
                {inspectResult.price_mismatches.length > 0 && (
                  <div className="inset-well p-3 space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                      {t('vision.priceMismatchesTitle')}
                    </div>
                    <div className="space-y-1.5">
                      {inspectResult.price_mismatches.map((pm, idx) => (
                        <div
                          key={idx}
                          className="rounded-xl bg-white dark:bg-stone-900 border border-rose-200/70 dark:border-rose-900/60 p-2.5 text-xs space-y-1"
                        >
                          <div className="font-bold">{pm.product_name}</div>
                          <div className="flex items-center justify-between text-[11px] tabular-nums">
                            <span>
                              {t('vision.shelfTagPrice')}: <strong>{formatMoney(pm.tag_price)}</strong>
                            </span>
                            <span>
                              {t('vision.catalogPrice')}: <strong>{formatMoney(pm.catalog_price)}</strong>
                            </span>
                          </div>
                          {pm.note && <div className="text-[11px] text-stone-500">{pm.note}</div>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* AI Findings */}
                {inspectResult.findings.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500 px-1">
                      {t('vision.findingsTitle')}
                    </div>
                    {inspectResult.findings.map((f, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-stone-200/70 dark:border-stone-800 bg-white dark:bg-stone-900 p-2.5 flex items-start gap-2 text-xs"
                      >
                        {f.severity === 'critical' || f.severity === 'warning' ? (
                          <AlertTriangle
                            size={14}
                            className={`shrink-0 mt-0.5 ${f.severity === 'critical' ? 'text-rose-600' : 'text-amber-500'}`}
                          />
                        ) : (
                          <ShieldCheck size={14} className="shrink-0 mt-0.5 text-emerald-600" />
                        )}
                        <div className="min-w-0">
                          <div className="font-bold text-ink-900 dark:text-ink-50">{f.title}</div>
                          {f.detail && <div className="text-[11px] text-stone-500 mt-0.5">{f.detail}</div>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Recognized Catalog Items + 1-Tap Send to POS */}
                {inspectResult.matched_items.length > 0 && (
                  <div className="inset-well p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                        {t('vision.recognizedItemsTitle')}
                      </span>
                      {inspectResult.matched_items.some((m) => m.matched_product_id) && (
                        <button
                          type="button"
                          onClick={handleSendInspectedItemsToPos}
                          className="pill-action !py-1 !px-2.5 text-[11px]"
                        >
                          <ShoppingCart size={12} /> {t('vision.sendToPosCart')}
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {inspectResult.matched_items.map((it, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200/60 dark:border-stone-700/60 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold truncate">{it.matched_product_name || it.label}</div>
                            <div className="text-[10px] text-stone-400">
                              × {it.count}
                              {it.catalog_price != null ? ` · ${formatMoney(it.catalog_price)}` : ''}
                              {it.expiry_date ? ` · Exp: ${it.expiry_date}` : ''}
                            </div>
                          </div>
                          <span
                            className={
                              it.condition === 'expired' || it.condition === 'damaged'
                                ? 'badge-danger text-[10px] shrink-0'
                                : it.condition === 'near_expiry'
                                  ? 'badge-warning text-[10px] shrink-0'
                                  : it.matched_product_id
                                    ? 'badge-success text-[10px] shrink-0'
                                    : 'badge-neutral text-[10px] shrink-0'
                            }
                          >
                            {it.condition !== 'good'
                              ? it.condition
                              : it.matched_product_id
                                ? t('vision.matchedBadge')
                                : t('vision.unmatchedBadge')}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Recommendations */}
                {inspectResult.recommendations.length > 0 && (
                  <div className="inset-well p-3 space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                      {t('vision.recommendationsTitle')}
                    </div>
                    <ul className="space-y-1 text-xs text-stone-700 dark:text-stone-200 list-disc pl-4">
                      {inspectResult.recommendations.map((rec, idx) => (
                        <li key={idx}>{rec}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : counterMode === 'teach' ? (
          <div className="lg:col-span-5 card p-4 sm:p-5 space-y-4" data-testid="vision-teach-panel">
            <div>
              <h2 className="font-display font-bold text-sm sm:text-base flex items-center gap-2">
                <Brain size={16} className="text-emerald-600" />
                {t('vision.teachTitle')}
              </h2>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">{t('vision.teachSubtitle')}</p>
            </div>

            {/* Search & Pick Product to Teach */}
            <div className="space-y-2">
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
                <input
                  type="text"
                  value={teachSearch}
                  onChange={(e) => setTeachSearch(e.target.value)}
                  placeholder={t('vision.searchProductToTeach')}
                  className="input !pl-9 !py-2 text-xs"
                />
              </div>

              <div className="max-h-52 overflow-y-auto space-y-1.5 pr-0.5">
                {filteredTeachProducts.slice(0, 40).map((p) => {
                  const angles = sigCountByProduct.get(p.id) || 0;
                  const active = p.id === teachProductId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setTeachProductId(p.id)}
                      className={`w-full text-left rounded-xl px-3 py-2 border transition flex items-center justify-between gap-2 ${
                        active
                          ? 'border-stone-900 dark:border-stone-100 bg-stone-100/90 dark:bg-stone-800'
                          : 'border-stone-200/70 dark:border-stone-800 bg-white dark:bg-stone-900 hover:bg-stone-50 dark:hover:bg-stone-800/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{p.name}</div>
                        <div className="text-[10px] text-stone-400 truncate">
                          {p.category_name || 'General'} · {formatMoney(p.price)}
                        </div>
                      </div>
                      <span className={angles > 0 ? 'badge-success shrink-0' : 'badge-neutral shrink-0'}>
                        {t('vision.anglesCount', { count: angles })}
                      </span>
                    </button>
                  );
                })}
                {filteredTeachProducts.length === 0 && (
                  <div className="inset-well text-center text-xs text-stone-400 py-6">{t('common.none')}</div>
                )}
              </div>
            </div>

            {/* Learned Angles Gallery for Selected Product */}
            {selectedTeachProduct && (
              <div className="inset-well space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-bold truncate">{selectedTeachProduct.name}</div>
                  <span className="badge-info">
                    {selectedProductSignatures.length} / 8
                  </span>
                </div>
                {selectedProductSignatures.length === 0 ? (
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 leading-relaxed">
                    {t('vision.teachTip')}
                  </p>
                ) : (
                  <div className="grid grid-cols-4 gap-2">
                    {selectedProductSignatures.map((sig) => (
                      <div
                        key={sig.id}
                        className="relative aspect-square rounded-xl overflow-hidden bg-stone-200 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 group"
                      >
                        {sig.thumbnail_url ? (
                          <img src={sig.thumbnail_url} alt={sig.label || 'angle'} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <Brain size={16} className="text-stone-400" />
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteSignature(sig)}
                          className="absolute top-1 right-1 w-5 h-5 rounded-full bg-stone-950/80 text-white flex items-center justify-center opacity-90 hover:bg-rose-600 transition"
                          aria-label="Delete angle"
                        >
                          <Trash2 size={10} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="lg:col-span-5 card p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display font-bold text-sm sm:text-base flex items-center gap-2">
                  <Layers size={16} className="text-stone-400" />
                  {t('vision.sessionTitle')}
                </h2>
                <p className="text-xs text-stone-400 mt-0.5">
                  {t('vision.sessionMeta', { units: totals.units, groups: totals.groups })}
                  {totals.estValue > 0 ? ` · ${formatMoney(totals.estValue)}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={addManualRow}
                  className="btn-secondary !py-1.5 !min-h-[34px] !px-2.5 text-xs"
                  title={t('vision.addItemManually')}
                >
                  <Plus size={13} /> {t('common.add')}
                </button>
                {sessionItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSessionItems([]);
                      setSelectedId(null);
                    }}
                    className="btn-icon !w-8 !h-8"
                    title={t('common.clearFilters')}
                    aria-label="Clear session"
                  >
                    <RotateCcw size={13} />
                  </button>
                )}
              </div>
            </div>

            {/* Summary Mini KPIs */}
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="inset-well !p-2.5">
                <div className="text-[10px] text-stone-400">{t('vision.totalCounted')}</div>
                <div className="font-display font-extrabold text-lg tabular-nums">{totals.units}</div>
              </div>
              <div className="inset-well !p-2.5">
                <div className="text-[10px] text-stone-400">{t('vision.matchedCatalog')}</div>
                <div className="font-display font-extrabold text-lg tabular-nums text-emerald-600">{totals.matched}</div>
              </div>
              <div className="inset-well !p-2.5">
                <div className="text-[10px] text-stone-400">{t('vision.newItems')}</div>
                <div className="font-display font-extrabold text-lg tabular-nums text-sky-600">{totals.toCreate}</div>
              </div>
            </div>

            {/* Detected Items List */}
            {sessionItems.length === 0 ? (
              <div className="inset-well py-10 px-4 text-center space-y-2">
                <ScanEye size={28} className="mx-auto text-stone-300 dark:text-stone-600" />
                <div className="text-xs font-semibold text-stone-600 dark:text-stone-300">{t('vision.emptyTitle')}</div>
                <p className="text-[11px] text-stone-400 leading-relaxed">{t('vision.emptyDesc')}</p>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[460px] overflow-y-auto pr-0.5">
                {sessionItems.map((item, idx) => {
                  const color = BOX_COLORS[idx % BOX_COLORS.length];
                  const isSel = item.detection_id === selectedId;
                  const variance =
                    item.current_stock != null && applyMode === 'set_stock' ? item.count - item.current_stock : null;

                  return (
                    <div
                      key={item.detection_id}
                      onClick={() => setSelectedId(item.detection_id)}
                      className={`rounded-2xl border p-3 space-y-2.5 transition cursor-pointer ${
                        isSel
                          ? 'border-stone-900 dark:border-stone-200 bg-stone-50/90 dark:bg-stone-800/50 shadow-xs'
                          : 'border-stone-200/70 dark:border-stone-800 bg-white dark:bg-stone-900'
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        {/* Thumbnail / Color Dot */}
                        <div className="relative w-12 h-12 rounded-xl overflow-hidden bg-stone-100 dark:bg-stone-800 shrink-0 border border-stone-200/70 dark:border-stone-700 flex items-center justify-center">
                          {item.thumbnail_url ? (
                            <img src={item.thumbnail_url} alt={item.label} className="w-full h-full object-cover" />
                          ) : (
                            <ScanEye size={18} className="text-stone-400" />
                          )}
                          <span
                            style={{ backgroundColor: color }}
                            className="absolute top-1 left-1 w-2.5 h-2.5 rounded-full ring-2 ring-white"
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <input
                              type="text"
                              value={item.label}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => updateItem(item.detection_id, { label: e.target.value })}
                              className="font-semibold text-xs sm:text-sm bg-transparent border-b border-transparent focus:border-stone-400 outline-none w-full truncate"
                            />
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSessionItems((prev) => prev.filter((x) => x.detection_id !== item.detection_id));
                              }}
                              className="p-1 text-stone-400 hover:text-rose-600 transition shrink-0"
                              aria-label={t('common.remove')}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                            {renderSourceBadge(item)}
                            <span className={item.matched_product_id ? 'badge-success' : 'badge-warning'}>
                              {item.matched_product_id ? t('vision.matchedBadge') : t('vision.unmatchedBadge')}
                            </span>
                            <span className="badge-neutral">{Math.round(item.confidence * 100)}%</span>
                            {item.current_stock != null && (
                              <span className="text-stone-400 tabular-nums">
                                Stock: {item.current_stock}
                                {variance != null && variance !== 0 && (
                                  <strong className={variance > 0 ? 'text-emerald-600 ml-1' : 'text-rose-600 ml-1'}>
                                    ({variance > 0 ? `+${variance}` : variance})
                                  </strong>
                                )}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Catalog Match & Category Assignment Row */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" onClick={(e) => e.stopPropagation()}>
                        <select
                          value={item.matched_product_id ? String(item.matched_product_id) : ''}
                          onChange={(e) => linkProduct(item.detection_id, e.target.value)}
                          className="w-full rounded-xl border border-stone-200/80 dark:border-stone-700 bg-white dark:bg-stone-900 px-2.5 py-1.5 text-xs outline-none"
                        >
                          <option value="">{t('vision.linkCatalogOption')}</option>
                          {products.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.stock_quantity} {p.unit})
                            </option>
                          ))}
                        </select>

                        <div className="relative flex items-center">
                          <Tag size={12} className="absolute left-2.5 text-stone-400 pointer-events-none" />
                          <input
                            type="text"
                            list="vision-categories-list"
                            value={item.category_name}
                            onChange={(e) => {
                              const name = e.target.value;
                              const found = categories.find((c) => c.name.toLowerCase() === name.trim().toLowerCase());
                              updateItem(item.detection_id, {
                                category_name: name,
                                category_id: found ? found.id : null,
                              });
                            }}
                            placeholder={t('vision.categoryPlaceholder')}
                            className="w-full rounded-xl border border-stone-200/80 dark:border-stone-700 bg-white dark:bg-stone-900 pl-7 pr-2.5 py-1.5 text-xs outline-none"
                          />
                        </div>
                      </div>

                      {/* 1-Tap "Remember This Look" when linked to a catalog product */}
                      {item.matched_product_id && (item.embedding || frozenCanvasRef.current) && (
                        <div className="flex items-center justify-between gap-2" onClick={(e) => e.stopPropagation()}>
                          <span className="text-[10px] text-stone-400 truncate">{item.notes || ''}</span>
                          <button
                            type="button"
                            disabled={savingLookId === item.detection_id}
                            onClick={() => handleRememberDetectionLook(item)}
                            className="inline-flex items-center gap-1 rounded-full bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 px-2.5 py-1 text-[10px] font-semibold text-stone-700 dark:text-stone-200 transition shrink-0"
                          >
                            {savingLookId === item.detection_id ? (
                              <Loader2 size={10} className="animate-spin" />
                            ) : (
                              <Brain size={10} className="text-emerald-600" />
                            )}
                            <span>{t('vision.rememberLook')}</span>
                          </button>
                        </div>
                      )}

                      {/* New Product Quick Fields when unmatched */}
                      {!item.matched_product_id && (
                        <div
                          className="flex items-center justify-between gap-2 pt-1 border-t border-stone-200/50 dark:border-stone-800"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <label className="inline-flex items-center gap-1.5 text-[11px] font-medium cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(item.create_if_new)}
                              onChange={(e) => updateItem(item.detection_id, { create_if_new: e.target.checked })}
                              className="rounded accent-stone-900"
                            />
                            <PackagePlus size={12} className="text-sky-600" />
                            <span>{t('vision.createAsNew')}</span>
                          </label>
                          {item.create_if_new && (
                            <input
                              type="number"
                              min={0}
                              value={item.price || ''}
                              onChange={(e) => updateItem(item.detection_id, { price: Number(e.target.value) || 0 })}
                              placeholder={t('vision.pricePlaceholder')}
                              className="w-28 rounded-xl border border-stone-200/80 dark:border-stone-700 bg-white dark:bg-stone-900 px-2.5 py-1 text-xs tabular-nums outline-none"
                            />
                          )}
                        </div>
                      )}

                      {/* Quantity Stepper */}
                      <div className="flex items-center justify-between gap-2 pt-1" onClick={(e) => e.stopPropagation()}>
                        <span className="text-[11px] text-stone-400">
                          {item.price > 0 ? formatMoney(item.price) : item.unit}
                        </span>
                        <div className="inline-flex items-center gap-1 bg-stone-100 dark:bg-stone-800 rounded-full p-0.5">
                          <button
                            type="button"
                            onClick={() => updateItem(item.detection_id, { count: Math.max(0, item.count - 1) })}
                            className="w-7 h-7 rounded-full bg-white dark:bg-stone-900 flex items-center justify-center shadow-xs active:scale-95"
                            aria-label="Decrease count"
                          >
                            <Minus size={13} />
                          </button>
                          <input
                            type="number"
                            min={0}
                            value={item.count}
                            onChange={(e) =>
                              updateItem(item.detection_id, {
                                count: Math.max(0, Math.round(Number(e.target.value) || 0)),
                              })
                            }
                            className="w-12 text-center text-xs font-extrabold tabular-nums bg-transparent outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => updateItem(item.detection_id, { count: item.count + 1 })}
                            className="w-7 h-7 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shadow-xs active:scale-95"
                            aria-label="Increase count"
                          >
                            <Plus size={13} />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <datalist id="vision-categories-list">
              {categories.map((c) => (
                <option key={c.id} value={c.name} />
              ))}
            </datalist>

            {/* Apply Mode & Commit / Send-to-POS Actions */}
            {sessionItems.length > 0 && (
              <div className="pt-3 border-t border-stone-200/60 dark:border-stone-800 space-y-2.5">
                <div>
                  <label className="label">{t('vision.applyModeLabel')}</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['set_stock', t('vision.modeSetStock')],
                        ['add_stock', t('vision.modeAddStock')],
                        ['categorize_only', t('vision.modeCategorize')],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setApplyMode(key)}
                        className={`rounded-xl py-2 px-2 text-[11px] font-semibold transition ${
                          applyMode === key
                            ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-xs'
                            : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={applying}
                  onClick={handleApplySession}
                  className="btn-primary w-full !py-3 text-sm"
                  data-testid="vision-apply-btn"
                >
                  {applying ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                  <span>{t('vision.applySession')}</span>
                </button>

                {totals.matched > 0 && (
                  <button
                    type="button"
                    onClick={handleSendToPosCart}
                    className="btn-secondary w-full !py-2.5 text-xs"
                    data-testid="vision-send-pos-btn"
                  >
                    <ShoppingCart size={15} />
                    <span>{t('vision.sendToPosCart')}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      )}
    </div>
  );
}
