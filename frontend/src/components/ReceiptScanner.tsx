import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Camera,
  CameraOff,
  ReceiptText,
  Sparkles,
  Loader2,
  SwitchCamera,
  Zap,
  ZapOff,
  Upload,
  Check,
  X,
  Plus,
  Trash2,
  AlertTriangle,
  Boxes,
  Wallet,
  CreditCard,
  RotateCcw,
  CheckCircle2,
  FileText,
  Building2,
  ArrowRight,
} from 'lucide-react';
import { api, shouldFallBackOffline } from '../lib/api';
import { runSync } from '../lib/sync';
import {
  getOfflineProducts,
  getOfflineCategories,
  saveOfflineProduct,
  adjustOfflineStock,
  recordOfflineExpense,
  saveOfflineDue,
} from '../lib/offlineData';
import { captureFrameAsJpeg, cropThumbnail, type VisualCatalogProduct, type VisualCategory } from '../lib/visualCounter';
import { useToast } from './ui/Toast';
import { useI18n, useT } from '../lib/i18n';
import { formatMoney } from '../lib/format';

export type ReceiptDocType = 'supplier_purchase' | 'operational_expense' | 'mixed' | 'customer_credit';
export type LineRoute = 'stock' | 'expense' | 'ignore';
export type PaymentStatus = 'paid' | 'partial' | 'unpaid';

export interface ScannedReceiptLine {
  line_id: string;
  route_to: LineRoute;
  raw_description: string;
  product_name: string;
  matched_product_id: number | null;
  matched_product_name: string | null;
  current_stock: number | null;
  current_cost: number | null;
  create_if_new: boolean;
  category_id: number | null;
  category_name: string;
  quantity: number;
  unit: string;
  unit_cost: number;
  line_total: number;
  suggested_retail_price: number;
  notes: string | null;
}

export interface ScannedReceiptDraft {
  document_type: ReceiptDocType;
  confidence: number;
  summary: string | null;
  vendor_name: string;
  vendor_phone: string;
  vendor_address: string;
  matched_supplier_id: number | null;
  matched_customer_id: number | null;
  receipt_number: string;
  receipt_date: string;
  due_date: string;
  currency: string;
  subtotal: number;
  tax: number;
  discount: number;
  total_amount: number;
  amount_paid: number;
  balance_due: number;
  payment_status: PaymentStatus;
  payment_method: 'cash' | 'momo' | 'om' | 'card' | 'credit' | 'other';
  accounting_notes: string[];
  lines: ScannedReceiptLine[];
  note: string;
  cost_strategy: 'latest' | 'weighted_average';
  record_stock_as_expense: boolean;
  image_thumbnail: string | null;
  provider_label: string;
}

export interface ReceiptScannerProps {
  embedded?: boolean;
  onClose?: () => void;
  onCommitted?: (result: any) => void;
}

const EXPENSE_CATEGORIES = ['Transport', 'Utilities', 'Packaging', 'Fuel', 'Rent', 'Maintenance', 'Supplies', 'General'];
const UNIT_OPTIONS = ['pcs', 'carton', 'pack', 'sachet', 'btl', 'can', 'box', 'jar', 'kg', 'g', 'L', 'pair'];

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function ReceiptScanner({ embedded = false, onClose, onCommitted }: ReceiptScannerProps) {
  const t = useT();
  const { language } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  const cameraReqIdRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [products, setProducts] = useState<VisualCatalogProduct[]>([]);
  const [categories, setCategories] = useState<VisualCategory[]>([]);
  const [cloudReady, setCloudReady] = useState(false);

  const [phase, setPhase] = useState<'capture' | 'review' | 'success'>('capture');
  const [cameraState, setCameraState] = useState<'starting' | 'live' | 'denied' | 'unavailable'>('starting');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [committing, setCommitting] = useState(false);

  const [draft, setDraft] = useState<ScannedReceiptDraft | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<any | null>(null);
  const [commitResult, setCommitResult] = useState<any | null>(null);

  useEffect(() => {
    Promise.all([
      api
        .get<VisualCatalogProduct[]>('/products', { timeout: 5000 })
        .catch(() => getOfflineProducts().then((rows) => rows as any)),
      api
        .get<VisualCategory[]>('/products/categories/all', { timeout: 5000 })
        .catch(() => getOfflineCategories()),
      api.get<{ cloud_ai_ready: boolean }>('/vision/capabilities', { timeout: 4000 }).catch(() => ({ cloud_ai_ready: false })),
    ]).then(([p, c, cap]) => {
      setProducts(Array.isArray(p) ? p : []);
      setCategories(Array.isArray(c) ? c : []);
      setCloudReady(Boolean(cap?.cloud_ai_ready));
    });
  }, []);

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
      setCameraState('unavailable');
      return;
    }
    setCameraState('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1600 },
          height: { ideal: 1200 },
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
      setCameraState('live');
    } catch (err: any) {
      if (!mountedRef.current || reqId !== cameraReqIdRef.current) return;
      setCameraState(err?.name === 'NotAllowedError' ? 'denied' : 'unavailable');
    }
  }, [facingMode, stopCamera]);

  useEffect(() => {
    if (phase === 'capture') startCamera();
    else stopCamera();
    return () => stopCamera();
  }, [phase, startCamera, stopCamera]);

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track) return;
    try {
      const next = !torchOn;
      await (track as any).applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch {
      // ignore
    }
  }

  function startBlankManualReceipt(thumb: string | null = null) {
    setDuplicateWarning(null);
    setDraft({
      document_type: 'supplier_purchase',
      confidence: 1,
      summary: null,
      vendor_name: '',
      vendor_phone: '',
      vendor_address: '',
      matched_supplier_id: null,
      matched_customer_id: null,
      receipt_number: '',
      receipt_date: todayIso(),
      due_date: '',
      currency: 'XAF',
      subtotal: 0,
      tax: 0,
      discount: 0,
      total_amount: 0,
      amount_paid: 0,
      balance_due: 0,
      payment_status: 'paid',
      payment_method: 'cash',
      accounting_notes: [],
      lines: [
        {
          line_id: `manual-${Date.now()}`,
          route_to: 'stock',
          raw_description: '',
          product_name: '',
          matched_product_id: null,
          matched_product_name: null,
          current_stock: null,
          current_cost: null,
          create_if_new: true,
          category_id: categories[0]?.id ?? null,
          category_name: categories[0]?.name || 'General',
          quantity: 1,
          unit: 'pcs',
          unit_cost: 0,
          line_total: 0,
          suggested_retail_price: 0,
          notes: null,
        },
      ],
      note: '',
      cost_strategy: 'latest',
      record_stock_as_expense: false,
      image_thumbnail: thumb,
      provider_label: 'Manual Entry',
    });
    setPhase('review');
  }

  async function scanReceiptFrame(canvas: HTMLCanvasElement, base64: string) {
    setScanning(true);
    setDuplicateWarning(null);
    const thumb = cropThumbnail(canvas, null, 240);
    try {
      const res = await api.post<any>(
        '/vision/receipt/scan',
        {
          image_base64: base64,
          mime_type: 'image/jpeg',
          language,
        },
        { timeout: 28000 }
      );

      if (res && res.mode === 'cloud_ai' && res.receipt) {
        const r = res.receipt;
        setDuplicateWarning(res.duplicate_warning || null);
        setDraft({
          document_type: r.document_type || 'supplier_purchase',
          confidence: Number(r.confidence || 0.9),
          summary: r.summary || null,
          vendor_name: r.vendor_name || '',
          vendor_phone: r.vendor_phone || '',
          vendor_address: r.vendor_address || '',
          matched_supplier_id: r.matched_supplier_id ?? null,
          matched_customer_id: r.matched_customer_id ?? null,
          receipt_number: r.receipt_number || '',
          receipt_date: r.receipt_date || todayIso(),
          due_date: r.due_date || '',
          currency: r.currency || 'XAF',
          subtotal: Number(r.subtotal || 0),
          tax: Number(r.tax || 0),
          discount: Number(r.discount || 0),
          total_amount: Number(r.total_amount || 0),
          amount_paid: Number(r.amount_paid || 0),
          balance_due: Number(r.balance_due || 0),
          payment_status: r.payment_status || 'paid',
          payment_method: r.payment_method || 'cash',
          accounting_notes: Array.isArray(r.accounting_notes) ? r.accounting_notes : [],
          lines: Array.isArray(r.lines) ? r.lines : [],
          note: '',
          cost_strategy: 'latest',
          record_stock_as_expense: false,
          image_thumbnail: thumb,
          provider_label: res.provider || 'Cloud AI Vision',
        });
        setPhase('review');
      } else {
        toast.info(t('receiptScan.noCloudKeyFallback'));
        startBlankManualReceipt(thumb);
      }
    } catch (err: any) {
      toast.error(err?.message || t('receiptScan.scanFailed'));
      startBlankManualReceipt(thumb);
    } finally {
      setScanning(false);
    }
  }

  async function handleSnapFromCamera() {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || scanning) return;
    // Sharper 1400px capture for small printed & handwritten receipt text
    const frame = captureFrameAsJpeg(video, 1400, 0.85);
    await scanReceiptFrame(frame.canvas, frame.base64);
  }

  async function handleUploadReceiptPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Could not read receipt photo'));
        img.src = url;
      });
      const frame = captureFrameAsJpeg(img, 1400, 0.86);
      await scanReceiptFrame(frame.canvas, frame.base64);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to read receipt image');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // Smart line helpers with live total recalculation
  function updateLinesAndTotals(updater: (lines: ScannedReceiptLine[]) => ScannedReceiptLine[]) {
    setDraft((prev) => {
      if (!prev) return prev;
      const nextLines = updater(prev.lines);
      const linesSum = nextLines.reduce((s, l) => s + (l.route_to !== 'ignore' ? Number(l.line_total || 0) : 0), 0);
      const nextTotal = Math.max(0, linesSum + Number(prev.tax || 0) - Number(prev.discount || 0));
      let nextPaid = prev.amount_paid;
      let nextDue = prev.balance_due;
      if (prev.payment_status === 'paid') {
        nextPaid = nextTotal;
        nextDue = 0;
      } else if (prev.payment_status === 'unpaid') {
        nextPaid = 0;
        nextDue = nextTotal;
      } else {
        nextPaid = Math.min(prev.amount_paid, nextTotal);
        nextDue = Math.max(0, nextTotal - nextPaid);
      }
      return {
        ...prev,
        lines: nextLines,
        subtotal: linesSum,
        total_amount: nextTotal,
        amount_paid: nextPaid,
        balance_due: nextDue,
      };
    });
  }

  function updateLine(lineId: string, patch: Partial<ScannedReceiptLine>) {
    updateLinesAndTotals((lines) =>
      lines.map((l) => {
        if (l.line_id !== lineId) return l;
        const merged = { ...l, ...patch };
        if ('quantity' in patch || 'unit_cost' in patch) {
          merged.line_total = Math.round(Math.max(0, Number(merged.quantity) || 0) * Math.max(0, Number(merged.unit_cost) || 0) * 100) / 100;
        }
        return merged;
      })
    );
  }

  function linkLineToProduct(lineId: string, productIdStr: string) {
    if (!productIdStr) {
      updateLine(lineId, {
        matched_product_id: null,
        matched_product_name: null,
        current_stock: null,
        current_cost: null,
        create_if_new: true,
      });
      return;
    }
    const prod = products.find((p) => String(p.id) === productIdStr);
    if (!prod) return;
    updateLine(lineId, {
      matched_product_id: prod.id,
      matched_product_name: prod.name,
      product_name: prod.name,
      current_stock: Number(prod.stock_quantity),
      current_cost: Number(prod.cost),
      unit: prod.unit || 'pcs',
      category_id: prod.category_id ?? null,
      category_name: prod.category_name || 'General',
      suggested_retail_price: Number(prod.price),
      create_if_new: false,
    });
  }

  function addManualLine(route: LineRoute = 'stock') {
    updateLinesAndTotals((lines) => [
      ...lines,
      {
        line_id: `line-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        route_to: route,
        raw_description: '',
        product_name: '',
        matched_product_id: null,
        matched_product_name: null,
        current_stock: null,
        current_cost: null,
        create_if_new: route === 'stock',
        category_id: route === 'stock' ? categories[0]?.id ?? null : null,
        category_name: route === 'stock' ? categories[0]?.name || 'General' : 'Transport',
        quantity: 1,
        unit: 'pcs',
        unit_cost: 0,
        line_total: 0,
        suggested_retail_price: 0,
        notes: null,
      },
    ]);
  }

  function setPaymentStatus(status: PaymentStatus) {
    setDraft((prev) => {
      if (!prev) return prev;
      if (status === 'paid') {
        return { ...prev, payment_status: 'paid', amount_paid: prev.total_amount, balance_due: 0 };
      }
      if (status === 'unpaid') {
        return { ...prev, payment_status: 'unpaid', amount_paid: 0, balance_due: prev.total_amount, payment_method: 'credit' };
      }
      const half = Math.round(prev.total_amount / 2);
      const nextPaid = prev.amount_paid > 0 && prev.amount_paid < prev.total_amount ? prev.amount_paid : half;
      return { ...prev, payment_status: 'partial', amount_paid: nextPaid, balance_due: Math.max(0, prev.total_amount - nextPaid) };
    });
  }

  // Live smart routing preview counts
  const routingPreview = useMemo(() => {
    if (!draft) return { stockUnits: 0, restockCount: 0, newProdCount: 0, stockTotal: 0, expCount: 0, expTotal: 0 };
    let stockUnits = 0;
    let restockCount = 0;
    let newProdCount = 0;
    let stockTotal = 0;
    let expCount = 0;
    let expTotal = 0;

    for (const l of draft.lines) {
      if (l.route_to === 'stock' && draft.document_type !== 'customer_credit') {
        stockUnits += Math.max(0, Number(l.quantity) || 0);
        stockTotal += Math.max(0, Number(l.line_total) || 0);
        if (l.matched_product_id) restockCount++;
        else if (l.create_if_new) newProdCount++;
      } else if (l.route_to === 'expense') {
        expCount++;
        expTotal += Math.max(0, Number(l.line_total) || 0);
      }
    }
    if (draft.document_type === 'operational_expense' && expCount === 0 && draft.total_amount > 0) {
      expCount = 1;
      expTotal = draft.total_amount;
    }
    return { stockUnits, restockCount, newProdCount, stockTotal, expCount, expTotal };
  }, [draft]);

  async function handleCommitReceipt() {
    if (!draft) return;
    if (draft.total_amount <= 0 && draft.lines.length === 0) {
      toast.error(t('receiptScan.emptyReceiptError'));
      return;
    }

    setCommitting(true);
    try {
      let res: any;
      try {
        res = await api.post<any>(
          '/vision/receipt/commit',
          {
            document_type: draft.document_type,
            vendor_name: draft.vendor_name.trim() || 'Supplier',
            vendor_phone: draft.vendor_phone.trim() || null,
            vendor_address: draft.vendor_address.trim() || null,
            matched_supplier_id: draft.matched_supplier_id,
            matched_customer_id: draft.matched_customer_id,
            receipt_number: draft.receipt_number.trim() || null,
            receipt_date: draft.receipt_date || todayIso(),
            due_date: draft.due_date || null,
            currency: draft.currency || 'XAF',
            subtotal: draft.subtotal,
            tax: draft.tax,
            discount: draft.discount,
            total_amount: draft.total_amount,
            amount_paid: draft.amount_paid,
            balance_due: draft.balance_due,
            payment_status: draft.payment_status,
            payment_method: draft.payment_method,
            cost_strategy: draft.cost_strategy,
            record_stock_as_expense: draft.record_stock_as_expense,
            note: draft.note.trim() || null,
            image_thumbnail: draft.image_thumbnail,
            lines: draft.lines,
          },
          { timeout: 12000 }
        );
      } catch (err) {
        if (!shouldFallBackOffline(err)) throw err;
        // Offline receipt commit: apply stock restocks, new products, expenses, and dues locally into Dexie + outbox
        let productsRestocked = 0;
        let productsCreated = 0;
        let expensesLogged = 0;
        let dueCreated = false;

        for (const l of draft.lines || []) {
          const qty = Math.max(0, Number(l.quantity) || 0);
          if (l.route_to === 'stock' && draft.document_type !== 'customer_credit') {
            if (l.matched_product_id && qty > 0) {
              await adjustOfflineStock(
                l.matched_product_id,
                qty,
                `Receipt ${draft.receipt_number || draft.vendor_name || ''}`.trim(),
                'restock'
              );
              productsRestocked++;
            } else if (!l.matched_product_id && l.create_if_new && (l.product_name || l.raw_description)?.trim()) {
              await saveOfflineProduct({
                name: (l.product_name || l.raw_description).trim(),
                price: Number(l.suggested_retail_price || l.unit_cost || 0),
                cost: Number(l.unit_cost || 0),
                stock_quantity: qty,
                unit: l.unit || 'pcs',
                category_id: l.category_id ?? null,
                category_name: l.category_name || null,
                supplier: draft.vendor_name.trim() || null,
              });
              productsCreated++;
            }
          } else if (l.route_to === 'expense' && Number(l.line_total) > 0) {
            await recordOfflineExpense({
              category: l.category_name || 'General',
              amount: Number(l.line_total),
              description: `${draft.vendor_name || 'Receipt'}: ${l.product_name || l.raw_description || ''}`.trim(),
            });
            expensesLogged++;
          }
        }

        if (draft.document_type === 'operational_expense' && expensesLogged === 0 && draft.total_amount > 0) {
          await recordOfflineExpense({
            category: 'General',
            amount: draft.total_amount,
            description: `${draft.vendor_name || 'Receipt'} ${draft.receipt_number || ''}`.trim(),
          });
          expensesLogged++;
        }

        if (draft.balance_due > 0 && draft.payment_status !== 'paid') {
          await saveOfflineDue({
            due_type: draft.document_type === 'customer_credit' ? 'receivable' : 'payable',
            party_name: draft.vendor_name.trim() || 'Supplier',
            party_phone: draft.vendor_phone.trim() || null,
            reference: draft.receipt_number.trim() || null,
            total_amount: draft.total_amount,
            amount_paid: draft.amount_paid,
            due_date: draft.due_date || null,
            note: draft.note.trim() || 'Auto-logged from scanned receipt',
            payment_method: draft.payment_method,
          });
          dueCreated = true;
        }

        res = {
          ok: true,
          offline: true,
          summary: {
            products_restocked: productsRestocked,
            products_created: productsCreated,
            expenses_logged: expensesLogged,
            due_created: dueCreated,
          },
        };
      }

      setCommitResult(res);
      setPhase('success');
      toast.success(t('receiptScan.commitSuccess'));
      // Refresh local Dexie catalog immediately so POS reflects new stock/products
      runSync({ force: true }).catch(() => {});
      onCommitted?.(res);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to apply receipt');
    } finally {
      setCommitting(false);
    }
  }

  const body = (
    <div className="space-y-4">
      {!embedded && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-stone-200/80 dark:border-stone-800 bg-white dark:bg-stone-900 sticky top-0 z-20">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <ReceiptText size={18} />
            </div>
            <div className="min-w-0">
              <h2 className="font-display font-bold text-sm sm:text-base text-ink-900 dark:text-ink-50 truncate">
                {t('receiptScan.title')}
              </h2>
              <p className="text-[11px] text-stone-400 truncate">{t('receiptScan.subtitle')}</p>
            </div>
          </div>
          {onClose && (
            <button onClick={onClose} className="btn-icon" aria-label="Close">
              <X size={18} />
            </button>
          )}
        </div>
      )}

      <div className={embedded ? '' : 'px-3 sm:px-5 pb-8 max-w-4xl mx-auto'}>
        {/* ============ STAGE 1: CAMERA / UPLOAD CAPTURE ============ */}
        {phase === 'capture' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-7 card overflow-hidden p-0">
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-stone-950 text-white">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                  <Sparkles size={13} className="text-emerald-400" />
                  {cloudReady ? t('receiptScan.aiReaderReady') : t('receiptScan.manualReady')}
                </span>
                <div className="flex items-center gap-1.5">
                  {torchAvailable && (
                    <button
                      type="button"
                      onClick={toggleTorch}
                      className={`w-8 h-8 rounded-full flex items-center justify-center ${
                        torchOn ? 'bg-amber-400 text-stone-950' : 'bg-white/10 text-white'
                      }`}
                    >
                      {torchOn ? <Zap size={14} /> : <ZapOff size={14} />}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                    className="w-8 h-8 rounded-full bg-white/10 text-white flex items-center justify-center"
                  >
                    <SwitchCamera size={14} />
                  </button>
                </div>
              </div>

              <div className="relative bg-black aspect-[3/4] sm:aspect-[4/3] overflow-hidden flex items-center justify-center">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className={`w-full h-full object-cover ${cameraState === 'live' ? 'opacity-100' : 'opacity-0'}`}
                />

                {/* Vertical Document Framing Guide */}
                {cameraState === 'live' && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-5">
                    <div className="relative w-[80%] h-[88%] rounded-2xl border-2 border-dashed border-emerald-400/80">
                      <span className="absolute -top-0.5 -left-0.5 w-6 h-6 border-t-4 border-l-4 border-emerald-400 rounded-tl-xl" />
                      <span className="absolute -top-0.5 -right-0.5 w-6 h-6 border-t-4 border-r-4 border-emerald-400 rounded-tr-xl" />
                      <span className="absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-4 border-l-4 border-emerald-400 rounded-bl-xl" />
                      <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-4 border-r-4 border-emerald-400 rounded-br-xl" />
                      <div className="absolute bottom-3 inset-x-3 text-center">
                        <span className="inline-block px-3 py-1 rounded-full bg-black/70 backdrop-blur-sm text-white text-[11px] font-medium">
                          {t('receiptScan.frameHint')}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {scanning && (
                  <div className="absolute inset-0 bg-black/70 flex flex-col items-center justify-center gap-2.5 text-white z-10 p-6 text-center">
                    <Loader2 size={34} className="animate-spin text-emerald-400" />
                    <div className="text-sm font-bold">{t('receiptScan.analyzing')}</div>
                    <div className="text-xs text-stone-300 max-w-xs">{t('receiptScan.analyzingHint')}</div>
                  </div>
                )}

                {(cameraState === 'denied' || cameraState === 'unavailable') && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 text-white gap-3">
                    <CameraOff size={32} className="text-stone-400" />
                    <div className="text-sm font-semibold">{t('vision.cameraUnavailable')}</div>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="btn-primary !bg-white !text-stone-900"
                    >
                      <Upload size={15} /> {t('receiptScan.uploadPhoto')}
                    </button>
                  </div>
                )}
              </div>

              <div className="p-3.5 bg-white dark:bg-stone-900 border-t border-stone-200/70 dark:border-stone-800 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={scanning}
                  className="btn-secondary"
                >
                  <Upload size={15} /> {t('receiptScan.uploadPhoto')}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleUploadReceiptPhoto}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={handleSnapFromCamera}
                  disabled={cameraState !== 'live' || scanning}
                  className="flex-1 min-h-[48px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-display font-bold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] disabled:opacity-40 shadow-sm"
                >
                  {scanning ? <Loader2 size={18} className="animate-spin" /> : <Camera size={18} />}
                  {t('receiptScan.snapButton')}
                </button>
                <button
                  type="button"
                  onClick={() => startBlankManualReceipt(null)}
                  className="btn-ghost"
                >
                  <FileText size={14} /> {t('receiptScan.manualEntry')}
                </button>
              </div>
            </div>

            {/* Right: Smart Auto-Routing Explainer */}
            <div className="lg:col-span-5 card p-4 sm:p-5 space-y-3.5">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                  <Sparkles size={18} />
                </div>
                <div>
                  <h3 className="font-display font-bold text-sm text-ink-900 dark:text-ink-50">
                    {t('receiptScan.smartRoutingTitle')}
                  </h3>
                  <p className="text-[11px] text-stone-400">{t('receiptScan.smartRoutingSubtitle')}</p>
                </div>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="inset-well flex items-start gap-2.5">
                  <Boxes size={16} className="text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-ink-900 dark:text-ink-50">{t('receiptScan.routeStockTitle')}</div>
                    <div className="text-[11px] text-stone-500">{t('receiptScan.routeStockBody')}</div>
                  </div>
                </div>
                <div className="inset-well flex items-start gap-2.5">
                  <Wallet size={16} className="text-sky-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-ink-900 dark:text-ink-50">{t('receiptScan.routeExpenseTitle')}</div>
                    <div className="text-[11px] text-stone-500">{t('receiptScan.routeExpenseBody')}</div>
                  </div>
                </div>
                <div className="inset-well flex items-start gap-2.5">
                  <CreditCard size={16} className="text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-ink-900 dark:text-ink-50">{t('receiptScan.routeDuesTitle')}</div>
                    <div className="text-[11px] text-stone-500">{t('receiptScan.routeDuesBody')}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ============ STAGE 2: SMART REVIEW & AUTO-ROUTING CONFIRMATION ============ */}
        {phase === 'review' && draft && (
          <div className="space-y-4 animate-fade-in">
            {/* Duplicate Receipt Alert */}
            {duplicateWarning && (
              <div className="rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 p-3.5 flex items-start gap-2.5 text-amber-900 dark:text-amber-200">
                <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-600" />
                <div className="text-xs space-y-0.5">
                  <div className="font-bold">{t('receiptScan.duplicateTitle')}</div>
                  <div>
                    {t('receiptScan.duplicateBody', {
                      vendor: duplicateWarning.vendor_name || 'Vendor',
                      amount: formatMoney(Number(duplicateWarning.total_amount) || 0),
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Top Card: Receipt Thumbnail + Document Type + Live Auto-Routing Preview */}
            <div className="card p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  {draft.image_thumbnail && (
                    <img
                      src={draft.image_thumbnail}
                      alt="Receipt"
                      className="w-16 h-20 rounded-xl object-cover border border-stone-200 shrink-0"
                    />
                  )}
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="badge-success">
                        <Sparkles size={10} /> {draft.provider_label}
                      </span>
                      <span className="badge-neutral tabular-nums">
                        {Math.round(draft.confidence * 100)}% conf.
                      </span>
                    </div>
                    {draft.summary && (
                      <p className="text-xs font-medium text-ink-800 dark:text-ink-200 leading-snug">{draft.summary}</p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDraft(null);
                    setPhase('capture');
                  }}
                  className="btn-secondary !min-h-[36px] !px-3"
                >
                  <RotateCcw size={13} /> {t('receiptScan.rescan')}
                </button>
              </div>

              {/* Document Type Switcher */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {(
                  [
                    ['supplier_purchase', t('receiptScan.docPurchase')],
                    ['mixed', t('receiptScan.docMixed')],
                    ['operational_expense', t('receiptScan.docExpense')],
                    ['customer_credit', t('receiptScan.docCustomerCredit')],
                  ] as const
                ).map(([dt, label]) => (
                  <button
                    key={dt}
                    type="button"
                    onClick={() => setDraft({ ...draft, document_type: dt })}
                    className={`py-2 px-2.5 rounded-xl text-xs font-semibold transition border ${
                      draft.document_type === dt
                        ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 border-stone-900'
                        : 'bg-white dark:bg-stone-900 text-stone-600 dark:text-stone-300 border-stone-200/80 dark:border-stone-800'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Live Smart Destination Pills */}
              <div className="flex flex-wrap gap-2">
                {routingPreview.stockUnits > 0 && (
                  <span className="badge-success tabular-nums">
                    <Boxes size={11} /> +{routingPreview.stockUnits} units → Stock & PO ({routingPreview.restockCount} restock, {routingPreview.newProdCount} new)
                  </span>
                )}
                {routingPreview.expCount > 0 && (
                  <span className="badge-info tabular-nums">
                    <Wallet size={11} /> {formatMoney(routingPreview.expTotal)} → Accounting Expenses ({routingPreview.expCount})
                  </span>
                )}
                {draft.balance_due > 0 && (
                  <span className="badge-warning tabular-nums">
                    <CreditCard size={11} /> {formatMoney(draft.balance_due)} →{' '}
                    {draft.document_type === 'customer_credit' ? t('dues.receivables') : t('dues.payables')}
                  </span>
                )}
              </div>

              {draft.accounting_notes.length > 0 && (
                <div className="inset-well text-[11px] text-stone-600 dark:text-stone-300 space-y-1">
                  {draft.accounting_notes.map((n, i) => (
                    <div key={i} className="flex items-start gap-1.5">
                      <Sparkles size={11} className="text-royal-500 shrink-0 mt-0.5" />
                      <span>{n}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Vendor / Party Header Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                <div className="sm:col-span-2">
                  <label className="label !mb-1 flex items-center gap-1.5">
                    <Building2 size={12} />
                    {draft.document_type === 'customer_credit' ? t('receiptScan.customerName') : t('receiptScan.vendorName')}
                    {draft.matched_supplier_id || draft.matched_customer_id ? (
                      <span className="badge-success text-[10px]">Matched</span>
                    ) : (
                      draft.vendor_name.trim() && <span className="badge-info text-[10px]">+ New</span>
                    )}
                  </label>
                  <input
                    type="text"
                    value={draft.vendor_name}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        vendor_name: e.target.value,
                        matched_supplier_id: null,
                        matched_customer_id: null,
                      })
                    }
                    placeholder="e.g. Ets Kamga Distribution, ENEO..."
                    className="input !min-h-[40px]"
                  />
                </div>
                <div>
                  <label className="label !mb-1">{t('receiptScan.receiptNumber')}</label>
                  <input
                    type="text"
                    value={draft.receipt_number}
                    onChange={(e) => setDraft({ ...draft, receipt_number: e.target.value })}
                    placeholder="FAC-001"
                    className="input !min-h-[40px] font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="label !mb-1">{t('receiptScan.receiptDate')}</label>
                  <input
                    type="date"
                    value={draft.receipt_date}
                    onChange={(e) => setDraft({ ...draft, receipt_date: e.target.value })}
                    className="input !min-h-[40px] text-xs"
                  />
                </div>
              </div>
            </div>

            {/* Line-by-Line Smart Router Cards */}
            <div className="card p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="section-title">{t('receiptScan.extractedLines', { count: draft.lines.length })}</h3>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => addManualLine('stock')}
                    className="btn-secondary !min-h-[34px] !px-2.5"
                  >
                    <Plus size={13} /> {t('receiptScan.addStockLine')}
                  </button>
                  <button
                    type="button"
                    onClick={() => addManualLine('expense')}
                    className="btn-secondary !min-h-[34px] !px-2.5"
                  >
                    <Plus size={13} /> {t('receiptScan.addExpenseLine')}
                  </button>
                </div>
              </div>

              {draft.lines.length === 0 ? (
                <div className="inset-well text-center py-5 text-xs text-stone-500">
                  {t('receiptScan.noLinesHint')}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {draft.lines.map((line) => (
                    <div
                      key={line.line_id}
                      className={`rounded-2xl border p-3 space-y-2.5 transition ${
                        line.route_to === 'ignore'
                          ? 'opacity-50 border-stone-200 bg-stone-50'
                          : line.route_to === 'expense'
                          ? 'border-sky-200/80 bg-sky-50/30 dark:bg-sky-950/20'
                          : 'border-emerald-200/80 bg-white dark:bg-stone-900'
                      }`}
                    >
                      {/* Top bar: Route switcher + delete */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          {(
                            [
                              ['stock', t('receiptScan.routeStock'), 'bg-emerald-600 text-white'],
                              ['expense', t('receiptScan.routeExpense'), 'bg-sky-600 text-white'],
                              ['ignore', t('receiptScan.routeSkip'), 'bg-stone-500 text-white'],
                            ] as const
                          ).map(([rt, lbl, activeCls]) => (
                            <button
                              key={rt}
                              type="button"
                              onClick={() => updateLine(line.line_id, { route_to: rt })}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
                                line.route_to === rt
                                  ? activeCls
                                  : 'bg-stone-100 dark:bg-stone-800 text-stone-500 hover:text-stone-800'
                              }`}
                            >
                              {lbl}
                            </button>
                          ))}
                          {line.route_to === 'stock' && (
                            <span className={line.matched_product_id ? 'badge-success text-[10px]' : 'badge-info text-[10px]'}>
                              {line.matched_product_id ? t('receiptScan.willRestock') : t('receiptScan.willCreateProduct')}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => updateLinesAndTotals((ls) => ls.filter((x) => x.line_id !== line.line_id))}
                          className="w-7 h-7 rounded-lg text-stone-400 hover:text-danger hover:bg-danger-soft flex items-center justify-center"
                          aria-label="Remove line"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      {line.route_to !== 'ignore' && (
                        <>
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                            <div className="sm:col-span-5">
                              <label className="text-[10px] font-semibold uppercase text-stone-400">
                                {line.route_to === 'stock' ? t('digitalizer.productName') : t('receiptScan.expenseDesc')}
                              </label>
                              <input
                                type="text"
                                value={line.product_name}
                                onChange={(e) => updateLine(line.line_id, { product_name: e.target.value })}
                                className="input !min-h-[38px] text-xs font-semibold mt-0.5"
                              />
                            </div>

                            {line.route_to === 'stock' ? (
                              <>
                                <div className="sm:col-span-4">
                                  <label className="text-[10px] font-semibold uppercase text-stone-400">
                                    {t('receiptScan.catalogMatch')}
                                  </label>
                                  <select
                                    value={line.matched_product_id ?? ''}
                                    onChange={(e) => linkLineToProduct(line.line_id, e.target.value)}
                                    className="input !min-h-[38px] text-xs mt-0.5"
                                  >
                                    <option value="">+ {t('receiptScan.createNewInCatalog')}</option>
                                    {products.map((p) => (
                                      <option key={p.id} value={p.id}>
                                        {p.name} (Stock: {p.stock_quantity})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div className="sm:col-span-3">
                                  <label className="text-[10px] font-semibold uppercase text-stone-400">
                                    {t('products.category')}
                                  </label>
                                  <input
                                    type="text"
                                    value={line.category_name}
                                    onChange={(e) => updateLine(line.line_id, { category_name: e.target.value, category_id: null })}
                                    className="input !min-h-[38px] text-xs mt-0.5"
                                  />
                                </div>
                              </>
                            ) : (
                              <div className="sm:col-span-4">
                                <label className="text-[10px] font-semibold uppercase text-stone-400">
                                  {t('receiptScan.expenseCategory')}
                                </label>
                                <select
                                  value={EXPENSE_CATEGORIES.includes(line.category_name) ? line.category_name : 'General'}
                                  onChange={(e) => updateLine(line.line_id, { category_name: e.target.value })}
                                  className="input !min-h-[38px] text-xs mt-0.5"
                                >
                                  {EXPENSE_CATEGORIES.map((c) => (
                                    <option key={c} value={c}>
                                      {c}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                          </div>

                          {/* Quantity, Unit, Unit Cost, Total, Retail Price */}
                          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                            {line.route_to === 'stock' && (
                              <>
                                <div>
                                  <label className="text-[10px] font-semibold uppercase text-stone-400">Qty</label>
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    value={line.quantity}
                                    onChange={(e) => updateLine(line.line_id, { quantity: Number(e.target.value) || 0 })}
                                    className="input !min-h-[38px] text-xs font-bold tabular-nums mt-0.5"
                                  />
                                </div>
                                <div>
                                  <label className="text-[10px] font-semibold uppercase text-stone-400">{t('products.unit')}</label>
                                  <select
                                    value={UNIT_OPTIONS.includes(line.unit) ? line.unit : 'pcs'}
                                    onChange={(e) => updateLine(line.line_id, { unit: e.target.value })}
                                    className="input !min-h-[38px] text-xs mt-0.5"
                                  >
                                    {UNIT_OPTIONS.map((u) => (
                                      <option key={u} value={u}>
                                        {u}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div>
                                  <label className="text-[10px] font-semibold uppercase text-stone-400">{t('receiptScan.unitCost')}</label>
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    value={line.unit_cost}
                                    onChange={(e) => updateLine(line.line_id, { unit_cost: Number(e.target.value) || 0 })}
                                    className="input !min-h-[38px] text-xs tabular-nums mt-0.5"
                                  />
                                </div>
                              </>
                            )}
                            <div>
                              <label className="text-[10px] font-semibold uppercase text-stone-400">{t('receiptScan.lineTotal')}</label>
                              <input
                                type="number"
                                inputMode="decimal"
                                value={line.line_total}
                                onChange={(e) => {
                                  const tot = Math.max(0, Number(e.target.value) || 0);
                                  const uc = line.quantity > 0 ? Math.round((tot / line.quantity) * 100) / 100 : tot;
                                  updateLinesAndTotals((ls) =>
                                    ls.map((x) => (x.line_id === line.line_id ? { ...x, line_total: tot, unit_cost: uc } : x))
                                  );
                                }}
                                className="input !min-h-[38px] text-xs font-bold tabular-nums mt-0.5"
                              />
                            </div>
                            {line.route_to === 'stock' && !line.matched_product_id && (
                              <div>
                                <label className="text-[10px] font-semibold uppercase text-emerald-600">{t('receiptScan.sellPrice')}</label>
                                <input
                                  type="number"
                                  inputMode="decimal"
                                  value={line.suggested_retail_price}
                                  onChange={(e) => updateLine(line.line_id, { suggested_retail_price: Number(e.target.value) || 0 })}
                                  className="input !min-h-[38px] text-xs font-bold tabular-nums mt-0.5 !border-emerald-300"
                                />
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Payment Status, Accounting Options & Dues Split */}
            <div className="card p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="section-title">{t('receiptScan.paymentAndDues')}</h3>
                <div className="flex gap-1.5">
                  {(
                    [
                      ['paid', t('receiptScan.paidFull')],
                      ['partial', t('receiptScan.paidPartial')],
                      ['unpaid', t('receiptScan.unpaidCredit')],
                    ] as const
                  ).map(([st, lbl]) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setPaymentStatus(st)}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold transition ${
                        draft.payment_status === st
                          ? st === 'paid'
                            ? 'bg-emerald-600 text-white'
                            : st === 'partial'
                            ? 'bg-amber-600 text-white'
                            : 'bg-rose-600 text-white'
                          : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="label !mb-1">{t('receiptScan.totalBilled')}</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    value={draft.total_amount}
                    onChange={(e) => {
                      const tot = Math.max(0, Number(e.target.value) || 0);
                      setDraft((prev) => {
                        if (!prev) return prev;
                        const paid = prev.payment_status === 'paid' ? tot : prev.payment_status === 'unpaid' ? 0 : Math.min(prev.amount_paid, tot);
                        return { ...prev, total_amount: tot, amount_paid: paid, balance_due: Math.max(0, tot - paid) };
                      });
                    }}
                    className="input font-display font-bold text-base tabular-nums"
                  />
                </div>
                <div>
                  <label className="label !mb-1">{t('receiptScan.amountPaidNow')}</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    value={draft.amount_paid}
                    disabled={draft.payment_status === 'unpaid'}
                    onChange={(e) => {
                      const paid = Math.max(0, Math.min(draft.total_amount, Number(e.target.value) || 0));
                      const bal = Math.max(0, draft.total_amount - paid);
                      setDraft({
                        ...draft,
                        amount_paid: paid,
                        balance_due: bal,
                        payment_status: bal <= 0 ? 'paid' : paid <= 0 ? 'unpaid' : 'partial',
                      });
                    }}
                    className="input font-bold tabular-nums"
                  />
                </div>
                <div>
                  <label className="label !mb-1">{t('receiptScan.balanceDue')}</label>
                  <div
                    className={`input flex items-center font-display font-extrabold tabular-nums ${
                      draft.balance_due > 0
                        ? '!bg-amber-50 !border-amber-300 !text-amber-800'
                        : '!bg-emerald-50 !border-emerald-200 !text-emerald-700'
                    }`}
                  >
                    {formatMoney(draft.balance_due)}
                  </div>
                </div>
              </div>

              {/* Automatic Dues Highlight when Balance > 0 */}
              {draft.balance_due > 0 && (
                <div className="rounded-2xl border border-amber-300/80 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                  <div className="text-xs text-amber-900 dark:text-amber-200 space-y-0.5">
                    <div className="font-bold flex items-center gap-1.5">
                      <CreditCard size={14} /> {t('receiptScan.autoDueNoticeTitle')}
                    </div>
                    <div>
                      {t('receiptScan.autoDueNoticeBody', {
                        amount: formatMoney(draft.balance_due),
                        party: draft.vendor_name || 'Supplier',
                      })}
                    </div>
                  </div>
                  <div>
                    <label className="label !mb-1 text-amber-900 dark:text-amber-200">{t('receiptScan.dueDateOptional')}</label>
                    <input
                      type="date"
                      value={draft.due_date}
                      onChange={(e) => setDraft({ ...draft, due_date: e.target.value })}
                      className="input !min-h-[40px] text-xs"
                    />
                  </div>
                </div>
              )}

              {/* Accounting Strategy Options */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="label !mb-1">{t('receiptScan.costStrategy')}</label>
                  <select
                    value={draft.cost_strategy}
                    onChange={(e) => setDraft({ ...draft, cost_strategy: e.target.value as 'latest' | 'weighted_average' })}
                    className="input !min-h-[40px] text-xs"
                  >
                    <option value="latest">{t('receiptScan.costLatest')}</option>
                    <option value="weighted_average">{t('receiptScan.costWeighted')}</option>
                  </select>
                </div>
                <div>
                  <label className="label !mb-1">{t('pos.paymentMethod')}</label>
                  <select
                    value={draft.payment_method}
                    onChange={(e) => setDraft({ ...draft, payment_method: e.target.value as any })}
                    className="input !min-h-[40px] text-xs"
                  >
                    <option value="cash">Cash</option>
                    <option value="momo">MTN MoMo</option>
                    <option value="om">Orange Money</option>
                    <option value="card">Card / Bank</option>
                    <option value="credit">Credit / On Account</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>

              {routingPreview.stockTotal > 0 && (
                <label className="flex items-start gap-2 text-xs text-stone-600 dark:text-stone-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.record_stock_as_expense}
                    onChange={(e) => setDraft({ ...draft, record_stock_as_expense: e.target.checked })}
                    className="mt-0.5 rounded border-stone-300"
                  />
                  <span>{t('receiptScan.cashBasisExpenseOption')}</span>
                </label>
              )}

              {/* Primary Atomic Apply CTA */}
              <button
                type="button"
                onClick={handleCommitReceipt}
                disabled={committing}
                className="w-full min-h-[52px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-display font-bold text-sm flex items-center justify-center gap-2 shadow-sm transition active:scale-[0.98] disabled:opacity-40"
              >
                {committing ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} />}
                {committing ? t('common.saving') : t('receiptScan.commitAll')}
              </button>
            </div>
          </div>
        )}

        {/* ============ STAGE 3: ATOMIC COMMIT SUCCESS BREAKDOWN ============ */}
        {phase === 'success' && commitResult && (
          <div className="card p-6 sm:p-8 text-center max-w-lg mx-auto space-y-5 animate-pop-in">
            <div className="w-16 h-16 rounded-3xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto">
              <CheckCircle2 size={36} />
            </div>
            <div>
              <h3 className="font-display font-bold text-xl text-ink-900 dark:text-ink-50">
                {t('receiptScan.successTitle')}
              </h3>
              <p className="text-xs text-stone-500 mt-1">{t('receiptScan.successSubtitle')}</p>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-left">
              <div className="inset-well">
                <div className="meta-label">{t('receiptScan.statStockAdded')}</div>
                <div className="font-display font-bold text-lg tabular-nums text-emerald-700">
                  +{commitResult.summary?.total_units_added || 0}
                </div>
                <div className="text-[11px] text-stone-400">
                  {commitResult.summary?.products_restocked || 0} restocked · {commitResult.summary?.products_created || 0} new
                </div>
              </div>
              <div className="inset-well">
                <div className="meta-label">{t('receiptScan.statExpenses')}</div>
                <div className="font-display font-bold text-lg tabular-nums text-sky-700">
                  {formatMoney(commitResult.summary?.expenses_total || 0)}
                </div>
                <div className="text-[11px] text-stone-400">
                  {commitResult.summary?.expenses_created || 0} entries logged
                </div>
              </div>
              <div className="inset-well col-span-2 flex items-center justify-between">
                <div>
                  <div className="meta-label">{t('receiptScan.statDueCreated')}</div>
                  <div className="font-display font-bold text-lg tabular-nums text-amber-700">
                    {formatMoney(commitResult.summary?.balance_due || 0)}
                  </div>
                </div>
                {commitResult.summary?.due_id && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose?.();
                      navigate('/admin/dues');
                    }}
                    className="btn-secondary !min-h-[36px]"
                  >
                    {t('receiptScan.openDues')} <ArrowRight size={14} />
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setDraft(null);
                  setCommitResult(null);
                  setPhase('capture');
                }}
                className="flex-1 btn-primary !min-h-[46px]"
              >
                <Camera size={16} /> {t('receiptScan.scanAnother')}
              </button>
              {onClose && (
                <button type="button" onClick={onClose} className="btn-secondary !min-h-[46px]">
                  {t('common.done')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <div className="fixed inset-0 z-50 bg-canvas dark:bg-stone-950 flex flex-col pt-safe animate-fade-in">
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">{body}</div>
    </div>
  );
}
