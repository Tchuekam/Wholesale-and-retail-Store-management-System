import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../../lib/api';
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
  type VisualCatalogProduct,
  type VisualCategory,
  type VisualDetectionItem,
} from '../../lib/visualCounter';
import { useToast } from '../../components/ui/Toast';
import { useI18n, useT } from '../../lib/i18n';
import { formatMoney } from '../../lib/format';

type CameraPhase = 'starting' | 'live' | 'frozen' | 'denied' | 'unavailable';
type ApplyMode = 'set_stock' | 'add_stock' | 'categorize_only';
type CounterMode = 'visual' | 'barcode_tally';

const BOX_COLORS = ['#12855A', '#2563EB', '#C97E14', '#9333EA', '#DC2626', '#0D9488'];

export default function VisualCounter() {
  const t = useT();
  const { language } = useI18n();
  const toast = useToast();

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const barcodeRafRef = useRef<number | null>(null);
  const lastBarcodeRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const frozenCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Store catalog & capabilities
  const [products, setProducts] = useState<VisualCatalogProduct[]>([]);
  const [categories, setCategories] = useState<VisualCategory[]>([]);
  const [cloudAiReady, setCloudAiReady] = useState(false);
  const [visionProvider, setVisionProvider] = useState<string>('On-Device Local Vision');

  // Camera state
  const [counterMode, setCounterMode] = useState<CounterMode>('visual');
  const [cameraPhase, setCameraPhase] = useState<CameraPhase>('starting');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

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

  // Load store catalog, categories & vision capability
  const loadCatalog = useCallback(async () => {
    try {
      const [p, c, cap] = await Promise.all([
        api.get<VisualCatalogProduct[]>('/products', { timeout: 5000 }),
        api.get<VisualCategory[]>('/products/categories/all', { timeout: 5000 }),
        api
          .get<{ cloud_ai_ready: boolean; provider: string }>('/vision/capabilities', { timeout: 4000 })
          .catch(() => ({ cloud_ai_ready: false, provider: 'On-Device Local Vision' })),
      ]);
      setProducts(Array.isArray(p) ? p : []);
      setCategories(Array.isArray(c) ? c : []);
      setCloudAiReady(Boolean(cap?.cloud_ai_ready));
      setVisionProvider(cap?.provider || 'On-Device Local Vision');
    } catch {
      const [localP, localC] = await Promise.all([getOfflineProducts(), getOfflineCategories()]);
      setProducts(localP as any);
      setCategories(localC);
      setCloudAiReady(false);
      setVisionProvider('On-Device Local Vision');
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('magida_vision_visited', '1');
    } catch {
      // ignore private storage restrictions
    }
    loadCatalog();
  }, [loadCatalog]);

  const stopCamera = useCallback(() => {
    if (barcodeRafRef.current) cancelAnimationFrame(barcodeRafRef.current);
    barcodeRafRef.current = null;
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
    setTorchOn(false);
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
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
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play();
      }
      const track = stream.getVideoTracks()[0];
      setTorchAvailable(Boolean((track?.getCapabilities?.() as any)?.torch));
      setCameraPhase('live');
    } catch (err: any) {
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
        setCameraPhase('denied');
      } else {
        setCameraPhase('unavailable');
      }
    }
  }, [facingMode, stopCamera]);

  useEffect(() => {
    startCamera();
    return () => stopCamera();
  }, [startCamera, stopCamera]);

  // Continuous rapid barcode tally loop when counterMode === 'barcode_tally' and camera is live
  useEffect(() => {
    if (counterMode !== 'barcode_tally' || cameraPhase !== 'live') {
      if (barcodeRafRef.current) cancelAnimationFrame(barcodeRafRef.current);
      return;
    }
    if (typeof window === 'undefined' || !('BarcodeDetector' in window)) return;

    let cancelled = false;
    let detector: any = null;
    try {
      // @ts-expect-error native BarcodeDetector
      detector = new window.BarcodeDetector({
        formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'],
      });
    } catch {
      return;
    }

    const tick = async () => {
      if (cancelled || !videoRef.current || videoRef.current.readyState < 2) {
        if (!cancelled) barcodeRafRef.current = requestAnimationFrame(tick);
        return;
      }
      try {
        const hits = await detector.detect(videoRef.current);
        const code = hits?.[0]?.rawValue?.trim();
        if (code) {
          const now = Date.now();
          if (code !== lastBarcodeRef.current.code || now - lastBarcodeRef.current.at > 1500) {
            lastBarcodeRef.current = { code, at: now };
            navigator.vibrate?.(45);
            handleBarcodeHit(code);
          }
        }
      } catch {
        // transient frame decode error
      }
      if (!cancelled) barcodeRafRef.current = requestAnimationFrame(tick);
    };

    barcodeRafRef.current = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (barcodeRafRef.current) cancelAnimationFrame(barcodeRafRef.current);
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
        confidence: matched ? 0.99 : 0.9,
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

  /** Run Cloud AI Vision when available, and seamlessly fall back to on-device CV + barcode engine. */
  async function runFrameAnalysis(source: HTMLVideoElement | HTMLImageElement) {
    setAnalyzing(true);
    setSceneSummary(null);
    try {
      const frame = captureFrameAsJpeg(source, 960, 0.82);
      frozenCanvasRef.current = frame.canvas;
      setFrozenUrl(frame.dataUrl);
      setCameraPhase('frozen');

      let detectedItems: VisualDetectionItem[] = [];
      let summary: string | null = null;
      let providerUsed = 'On-Device Local Vision';

      // 1. Attempt Cloud AI Vision if server has Gemini Vision keys active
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
            image_base64: frame.base64,
            mime_type: 'image/jpeg',
            language,
          },
          { timeout: 24000 }
        );

        if (res?.mode === 'cloud_ai' && Array.isArray(res.items) && res.items.length > 0) {
          providerUsed = res.provider || 'Gemini Vision';
          summary = res.scene_summary;
          detectedItems = res.items.map((item: any, idx: number) => {
            const box = item.bbox || null;
            const pins = box
              ? Array.from({ length: Math.min(item.count || 1, 20) }, (_, pIdx) => ({
                  id: `pin-ai-${idx}-${pIdx}-${Date.now()}`,
                  x: Math.min(0.96, Math.max(0.04, box.x + (box.w * (pIdx + 1)) / (Math.min(item.count || 1, 20) + 1))),
                  y: Math.min(0.96, Math.max(0.04, box.y + box.h / 2)),
                }))
              : [];
            return {
              ...item,
              pins,
              thumbnail_url:
                products.find((p) => p.id === item.matched_product_id)?.image_url ||
                cropThumbnail(frame.canvas, box),
              create_if_new: !item.matched_product_id,
            };
          });
        }
      } catch {
        // Offline or server unreachable — proceed straight to on-device CV
      }

      // 2. Fallback to real On-Device Computer Vision + BarcodeDetector
      if (detectedItems.length === 0) {
        const local = await analyzeFrameLocally(frame.canvas, products, categories);
        detectedItems = local.items;
        summary = local.scene_summary;
        providerUsed = 'On-Device Local Vision';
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
        // Ensure a manual tap-to-count group exists so tapping the frozen photo counts immediately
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
          thumbnail_url: cropThumbnail(frame.canvas, null),
          source: 'manual',
          create_if_new: false,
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

  const totals = useMemo(() => {
    const units = sessionItems.reduce((s, it) => s + Math.max(0, it.count), 0);
    const matched = sessionItems.filter((it) => it.matched_product_id != null).length;
    const toCreate = sessionItems.filter((it) => !it.matched_product_id && it.create_if_new).length;
    return { units, matched, toCreate, groups: sessionItems.length };
  }, [sessionItems]);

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
        // Offline Dexie application so camera stocktaking works 100% offline
        let updated = 0;
        let created = 0;
        for (const it of actionable) {
          if (it.matched_product_id) {
            if (applyMode !== 'categorize_only') {
              const cur = Number(it.current_stock ?? 0);
              const delta = applyMode === 'set_stock' ? it.count - cur : it.count;
              if (delta !== 0) {
                await adjustOfflineStock(
                  it.matched_product_id,
                  delta,
                  applyMode === 'add_stock' ? 'Visual camera restock (offline)' : 'Visual camera stocktake (offline)'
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
      await loadCatalog();
    } catch (err: any) {
      toast.error(err?.message || 'Could not apply visual session');
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="space-y-4 max-w-6xl pb-10">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="font-display font-extrabold text-xl sm:text-2xl flex items-center gap-2.5">
            <span>{t('vision.title')}</span>
            <span className={cloudAiReady ? 'badge-success' : 'badge-info'}>
              <Sparkles size={11} /> {cloudAiReady ? t('vision.engineCloud') : t('vision.engineLocal')}
            </span>
          </h1>
          <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">{t('vision.subtitle')}</p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setCounterMode('visual')}
            className={counterMode === 'visual' ? 'chip-on' : 'chip-off'}
            data-testid="vision-mode-visual"
          >
            <ScanEye size={14} /> {t('vision.modeVisual')}
          </button>
          <button
            type="button"
            onClick={() => {
              setCounterMode('barcode_tally');
              if (cameraPhase === 'frozen') startCamera();
            }}
            className={counterMode === 'barcode_tally' ? 'chip-on' : 'chip-off'}
            data-testid="vision-mode-barcode"
          >
            <ScanLine size={14} /> {t('vision.modeBarcode')}
          </button>
        </div>
      </div>

      {/* Main 2-Column Split: Camera Viewfinder + Session Tally & Categorizer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT: Live Camera / Frozen Annotated Frame */}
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
                          className="absolute border-2 rounded-xl transition cursor-pointer"
                        >
                          <span
                            style={{ backgroundColor: color }}
                            className="absolute -top-5 left-0 px-2 py-0.5 rounded-full text-[10px] font-bold text-white shadow whitespace-nowrap max-w-[180px] truncate"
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
                          className="absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full text-white text-[10px] font-extrabold shadow-md ring-2 ring-white flex items-center justify-center hover:scale-110 transition"
                        >
                          {pIdx + 1}
                        </button>
                      ))}
                    </React.Fragment>
                  );
                })}
              </>
            )}

            {/* Live Reticle Guide */}
            {cameraPhase === 'live' && (
              <div className="pointer-events-none absolute inset-4 sm:inset-8 border border-white/25 rounded-2xl">
                <span className="absolute top-0 left-0 w-6 h-6 border-t-2 border-l-2 border-white rounded-tl-xl" />
                <span className="absolute top-0 right-0 w-6 h-6 border-t-2 border-r-2 border-white rounded-tr-xl" />
                <span className="absolute bottom-0 left-0 w-6 h-6 border-b-2 border-l-2 border-white rounded-bl-xl" />
                <span className="absolute bottom-0 right-0 w-6 h-6 border-b-2 border-r-2 border-white rounded-br-xl" />
                {counterMode === 'barcode_tally' && (
                  <div className="absolute inset-x-8 top-1/2 h-0.5 bg-emerald-400/80 shadow-[0_0_12px_#34d399]" />
                )}
              </div>
            )}

            {/* Top Floating HUD */}
            <div className="absolute top-3 inset-x-3 flex items-center justify-between gap-2 z-10">
              <div className="rounded-full px-3 py-1.5 text-[11px] font-semibold bg-stone-950/80 text-white border border-white/15 backdrop-blur-md shadow-sm flex items-center gap-1.5">
                {cameraPhase === 'frozen' ? (
                  <>
                    <Crosshair size={12} className="text-emerald-400" />
                    <span>{t('vision.tapToPinHint')}</span>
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

              <div className="flex items-center gap-1.5">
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

            {/* Analyzing overlay */}
            {analyzing && (
              <div className="absolute inset-0 z-20 bg-stone-950/65 backdrop-blur-xs flex flex-col items-center justify-center gap-2 text-white">
                <Loader2 size={28} className="animate-spin" />
                <span className="text-xs font-semibold">{t('vision.analyzing')}</span>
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
                        fileInputRef.current?.click();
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
              {cameraPhase === 'frozen' ? (
                <button type="button" onClick={startCamera} className="btn-primary">
                  <Camera size={15} /> {t('vision.scanNextShelf')}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={cameraPhase !== 'live' || analyzing}
                  onClick={handleCaptureClick}
                  className="btn-primary"
                  data-testid="vision-capture-btn"
                >
                  <ScanEye size={15} /> {t('vision.captureAndCount')}
                </button>
              )}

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
            </div>

            {cameraPhase !== 'live' && cameraPhase !== 'starting' && (
              <button type="button" onClick={startCamera} className="btn-ghost !py-2 !min-h-[36px] text-xs">
                <RefreshCw size={13} /> {t('vision.retryCamera')}
              </button>
            )}
          </div>

          {sceneSummary && (
            <div className="inset-well flex items-start justify-between gap-2 text-xs">
              <div className="space-y-0.5">
                <div className="font-semibold text-ink-900 dark:text-ink-50">{sceneSummary}</div>
                <div className="text-[11px] text-stone-400">
                  {lastEngineUsed || visionProvider}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT: Session Counting Tray, Recognition Matcher & Auto-Categorizer */}
        <div className="lg:col-span-5 card p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display font-bold text-sm sm:text-base flex items-center gap-2">
                <Layers size={16} className="text-stone-400" />
                {t('vision.sessionTitle')}
              </h2>
              <p className="text-xs text-stone-400 mt-0.5">
                {t('vision.sessionMeta', { units: totals.units, groups: totals.groups })}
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
                    <div
                      className="flex items-center justify-between gap-2 pt-1"
                      onClick={(e) => e.stopPropagation()}
                    >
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
                            updateItem(item.detection_id, { count: Math.max(0, Math.round(Number(e.target.value) || 0)) })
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

          {/* Apply Mode & Commit Action */}
          {sessionItems.length > 0 && (
            <div className="pt-3 border-t border-stone-200/60 dark:border-stone-800 space-y-3">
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
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
