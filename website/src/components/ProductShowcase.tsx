import { useMemo, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  FileText,
  Globe2,
  Layers,
  Plus,
  Receipt,
  ScanEye,
  ShoppingCart,
  SlidersHorizontal,
  Store,
  Trash2,
  Truck,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useSiteCopy } from '../lib/i18n';
import shelfImg from '../assets/generated/vision-supermarket-aisle.webp';

function formatXaf(amount: number) {
  return `${Math.round(amount).toLocaleString('en-US')} XAF`;
}

export function ProductShowcase() {
  const { copy } = useSiteCopy();

  // --- Module A: Interactive Mini-POS State ---
  const [simOffline, setSimOffline] = useState(false);
  const [docMode, setDocMode] = useState<'receipt' | 'proforma'>('receipt');
  const [paymentMethod, setPaymentMethod] = useState('momo');
  const [cart, setCart] = useState<Record<string, number>>({ '1': 1, '2': 2 });
  const [checkoutDone, setCheckoutDone] = useState<'none' | 'queued' | 'synced'>('none');

  const cartLines = useMemo(() => {
    return copy.product.pos.catalog
      .filter((item) => (cart[item.id] || 0) > 0)
      .map((item) => ({ ...item, qty: cart[item.id] || 0 }));
  }, [cart, copy.product.pos.catalog]);

  const cartTotal = useMemo(
    () => cartLines.reduce((sum, line) => sum + line.price * line.qty, 0),
    [cartLines]
  );

  const addProduct = (id: string) => {
    setCheckoutDone('none');
    setCart((prev) => ({ ...prev, [id]: (prev[id] || 0) + 1 }));
  };

  const removeProduct = (id: string) => {
    setCheckoutDone('none');
    setCart((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleCheckout = () => {
    if (cartLines.length === 0) return;
    setCheckoutDone(simOffline ? 'queued' : 'synced');
  };

  // --- Module B: AI Visual Counter Interactive HUD ---
  const [visionMode, setVisionMode] = useState(0);
  const [visionCounts, setVisionCounts] = useState<Record<string, number>>({
    d1: 8,
    d2: 6,
    d3: 5,
    d4: 10,
  });
  const totalVisionUnits = Object.values(visionCounts).reduce((a, b) => a + b, 0);

  // --- Module C: Interactive Predictions & What-If Simulator ---
  const [horizon, setHorizon] = useState<7 | 30 | 90>(30);
  const [marginBoost, setMarginBoost] = useState(4);
  const [stockoutRecover, setStockoutRecover] = useState(65);
  const [expenseTrim, setExpenseTrim] = useState(5);

  const forecastSeries = useMemo(() => {
    const steps = 10;
    const baseDaily = 148000;
    const scale = horizon / 30;
    const boostFactor = 1 + marginBoost * 0.012 + (stockoutRecover / 100) * 0.09 + expenseTrim * 0.008;
    const points = Array.from({ length: steps }, (_, i) => {
      const t = i / (steps - 1);
      const seasonal = Math.sin(t * Math.PI * 2.4) * 14000;
      const expected = (baseDaily + seasonal + t * 28000) * boostFactor * scale;
      return {
        x: 24 + t * 372,
        conservative: expected * 0.84,
        expected,
        optimistic: expected * 1.15,
      };
    });
    const maxVal = Math.max(...points.map((p) => p.optimistic)) * 1.08;
    const minVal = Math.min(...points.map((p) => p.conservative)) * 0.88;
    const toY = (v: number) => 155 - ((v - minVal) / (maxVal - minVal || 1)) * 125;

    const lineExpected = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${toY(p.expected).toFixed(1)}`).join(' ');
    const bandPath = [
      ...points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${toY(p.optimistic).toFixed(1)}`),
      ...points
        .slice()
        .reverse()
        .map((p) => `L ${p.x.toFixed(1)} ${toY(p.conservative).toFixed(1)}`),
      'Z',
    ].join(' ');

    const healthScore = Math.min(97, Math.round(74 + marginBoost * 1.1 + stockoutRecover * 0.14 + expenseTrim * 0.6));
    const netDeltaPct = +(marginBoost * 1.15 + stockoutRecover * 0.09 + expenseTrim * 0.75).toFixed(1);
    return { lineExpected, bandPath, healthScore, netDeltaPct };
  }, [horizon, marginBoost, stockoutRecover, expenseTrim]);

  // --- Module D: Suite Tabs + 5-Language Preview ---
  const [suiteTab, setSuiteTab] = useState<'purchasing' | 'dues' | 'multistore' | 'languages'>('purchasing');
  const [selectedSampleLang, setSelectedSampleLang] = useState(0);

  const activeSuite = copy.product.suite.tabs.find((t) => t.id === suiteTab) || copy.product.suite.tabs[0];
  const activeLangSample = copy.product.suite.langSamples[selectedSampleLang] || copy.product.suite.langSamples[0];

  return (
    <section
      id="platform"
      className="relative bg-alabaster-100 text-ink-950 py-20 sm:py-28 arch-grid-light"
    >
      <div className="mx-auto max-w-7xl px-5 sm:px-6 lg:px-8 space-y-20 sm:space-y-28">
        {/* Section Header */}
        <div className="max-w-3xl space-y-5">
          <span className="eyebrow-light">{copy.product.eyebrow}</span>
          <h2 className="font-display font-extrabold text-[clamp(2.1rem,4.5vw,3.9rem)] leading-[1.03] tracking-[-0.035em] text-ink-950">
            {copy.product.title}
          </h2>
          <p className="text-base sm:text-lg text-ink-600 leading-relaxed max-w-2xl">
            {copy.product.subtitle}
          </p>
        </div>

        {/* =====================================================================
            MODULE A — INTERACTIVE POS, MOBILE MONEY, PRO FORMA & OFFLINE QUEUE
           ===================================================================== */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
          <div className="lg:col-span-5 space-y-5">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-magida-red">
              {copy.product.pos.tag}
            </span>
            <h3 className="font-display font-bold text-3xl sm:text-4xl leading-[1.08] text-ink-950">
              {copy.product.pos.title}
            </h3>
            <p className="text-[15px] leading-relaxed text-ink-600">{copy.product.pos.body}</p>
            <ul className="space-y-2.5 pt-1">
              {copy.product.pos.points.map((pt, i) => (
                <li key={i} className="flex items-start gap-2.5 text-sm text-ink-800">
                  <CheckCircle2 size={16} className="text-magida-orange-deep shrink-0 mt-0.5" />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-7">
            <div className="editorial-card rounded-[2rem] overflow-hidden">
              {/* Interactive Till Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-950/[0.08] bg-alabaster-50 px-5 py-4">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-ink-950 text-white">
                    <ShoppingCart size={15} />
                  </span>
                  <div>
                    <div className="text-xs font-bold text-ink-950">{copy.product.pos.simTitle}</div>
                    <div className="flex items-center gap-1.5 text-[11px] font-mono">
                      {simOffline ? (
                        <span className="inline-flex items-center gap-1 text-magida-orange-deep font-semibold">
                          <WifiOff size={11} />
                          {copy.product.pos.offline}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                          <Wifi size={11} />
                          {copy.product.pos.online}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Network Cut Simulator Toggle */}
                <button
                  type="button"
                  onClick={() => {
                    setSimOffline((v) => !v);
                    setCheckoutDone('none');
                  }}
                  className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold border transition-all ${
                    simOffline
                      ? 'bg-magida-orange/15 border-magida-orange text-magida-orange-deep'
                      : 'bg-alabaster-100 border-ink-950/10 text-ink-800 hover:border-magida-red/40'
                  }`}
                >
                  {simOffline ? <Wifi size={13} /> : <WifiOff size={13} />}
                  <span>
                    {simOffline ? copy.product.pos.restoreOnline : copy.product.pos.toggleOffline}
                  </span>
                </button>
              </div>

              {/* Till Split Content */}
              <div className="grid grid-cols-1 sm:grid-cols-12 divide-y sm:divide-y-0 sm:divide-x divide-ink-950/[0.08]">
                {/* Left Catalog Grid */}
                <div className="sm:col-span-6 p-4 sm:p-5 bg-alabaster-100/60 space-y-2.5">
                  {copy.product.pos.catalog.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => addProduct(item.id)}
                      className="w-full flex items-center justify-between gap-2 rounded-2xl bg-white p-3 text-left border border-ink-950/[0.07] hover:border-magida-orange/60 hover:shadow-sm transition-all active:scale-[0.99]"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-ink-950 truncate">{item.name}</div>
                        <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-ink-600 tabular">
                          <span className="font-semibold text-magida-red">{formatXaf(item.price)}</span>
                          <span className="text-ink-400">· {item.stock} {item.unit}</span>
                        </div>
                      </div>
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-alabaster-150 text-ink-950">
                        <Plus size={14} />
                      </span>
                    </button>
                  ))}
                </div>

                {/* Right Cart + Payment + Receipt/Proforma */}
                <div className="sm:col-span-6 p-4 sm:p-5 bg-white flex flex-col justify-between gap-4">
                  {/* Receipt vs Pro Forma Toggle */}
                  <div className="grid grid-cols-2 rounded-full bg-alabaster-150 p-1 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => {
                        setDocMode('receipt');
                        setCheckoutDone('none');
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-full py-1.5 transition-all ${
                        docMode === 'receipt' ? 'bg-ink-950 text-white shadow-sm' : 'text-ink-600'
                      }`}
                    >
                      <Receipt size={12} />
                      <span>{copy.product.pos.receiptMode}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDocMode('proforma');
                        setCheckoutDone('none');
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-full py-1.5 transition-all ${
                        docMode === 'proforma' ? 'bg-magida-orange text-white shadow-sm' : 'text-ink-600'
                      }`}
                    >
                      <FileText size={12} />
                      <span>{copy.product.pos.proformaMode}</span>
                    </button>
                  </div>

                  {/* Cart Lines */}
                  <div className="space-y-2 min-h-[96px]">
                    {cartLines.length === 0 ? (
                      <p className="text-xs text-ink-400 text-center py-6">{copy.product.pos.cartEmpty}</p>
                    ) : (
                      cartLines.map((line) => (
                        <div key={line.id} className="flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span className="font-semibold text-ink-950">{line.qty}× </span>
                            <span className="text-ink-800 truncate">{line.name}</span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-mono font-semibold tabular text-ink-950">
                              {formatXaf(line.price * line.qty)}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeProduct(line.id)}
                              aria-label={`Remove ${line.name}`}
                              className="text-ink-400 hover:text-magida-red transition-colors"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Payment Selector or Pro Forma Notice */}
                  {docMode === 'receipt' ? (
                    <div className="space-y-3 pt-2 border-t border-ink-950/[0.08]">
                      <div className="flex flex-wrap gap-1.5">
                        {copy.product.pos.payments.map((pm) => (
                          <button
                            key={pm.id}
                            type="button"
                            onClick={() => {
                              setPaymentMethod(pm.id);
                              setCheckoutDone('none');
                            }}
                            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold border transition-all ${
                              paymentMethod === pm.id
                                ? 'bg-magida-red text-white border-magida-red'
                                : 'bg-alabaster-100 text-ink-600 border-ink-950/10 hover:border-ink-950/30'
                            }`}
                          >
                            {pm.label}
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-ink-600">{copy.product.pos.total}</span>
                        <span className="font-display font-extrabold text-xl tabular text-ink-950">
                          {formatXaf(cartTotal)}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={handleCheckout}
                        disabled={cartLines.length === 0}
                        className="magida-cta-primary w-full py-2.5 text-xs disabled:opacity-40"
                      >
                        <span>{copy.product.pos.checkoutBtn}</span>
                      </button>

                      {checkoutDone !== 'none' && (
                        <div
                          className={`rounded-xl p-2.5 text-[11px] font-medium flex items-start gap-2 ${
                            checkoutDone === 'queued'
                              ? 'bg-magida-orange/15 text-magida-orange-deep border border-magida-orange/35'
                              : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          }`}
                        >
                          <Check size={14} className="shrink-0 mt-0.5" />
                          <span>
                            {checkoutDone === 'queued'
                              ? copy.product.pos.queuedBanner
                              : copy.product.pos.syncedBanner}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2.5 pt-2 border-t border-dashed border-ink-950/20">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[11px] font-bold text-magida-orange-deep">PRO-A7F2-0007</span>
                        <span className="font-display font-extrabold text-lg tabular text-ink-950">
                          {formatXaf(cartTotal)}
                        </span>
                      </div>
                      <p className="rounded-xl bg-alabaster-100 p-2.5 text-[11px] text-ink-600 leading-relaxed">
                        {copy.product.pos.proformaNote}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* =====================================================================
            MODULE B — AI VISUAL COUNTER & PRODUCT DIGITALIZER CAMERA HUD
           ===================================================================== */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
          <div className="lg:col-span-7 order-2 lg:order-1">
            <div className="relative rounded-[2rem] overflow-hidden bg-obsidian-950 border border-ink-950/15 shadow-editorial-card">
              {/* Top Camera HUD Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 bg-obsidian-900/95 border-b border-white/10">
                <span className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-magida-orange-glow">
                  <ScanEye size={14} />
                  {copy.product.vision.engineBadge}
                </span>
                <div className="flex items-center gap-1.5">
                  {copy.product.vision.modes.map((m, idx) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setVisionMode(idx)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition-all ${
                        visionMode === idx
                          ? 'bg-gradient-to-r from-magida-red to-magida-orange text-white'
                          : 'bg-white/[0.06] text-white/60 hover:text-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Camera Viewport with Live Interactive Bounding Boxes */}
              <div className="relative aspect-[16/10] w-full overflow-hidden">
                <img
                  src={shelfImg}
                  alt="Modern supermarket retail shelf analyzed by MAGIDA AI Visual Counter"
                  className="h-full w-full object-cover"
                  loading="lazy"
                />
                <div className="pointer-events-none absolute inset-0 bg-obsidian-950/20" />

                {/* Subtle Optical Scanline */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-magida-orange/30 via-magida-orange/10 to-transparent animate-magida-scan"
                />

                {/* Clickable Bounding Boxes */}
                {copy.product.vision.detections.map((det) => {
                  const count = visionCounts[det.id] ?? det.count;
                  return (
                    <button
                      key={det.id}
                      type="button"
                      onClick={() =>
                        setVisionCounts((prev) => ({ ...prev, [det.id]: (prev[det.id] ?? det.count) + 1 }))
                      }
                      style={{
                        left: `${det.x}%`,
                        top: `${det.y}%`,
                        width: `${det.w}%`,
                        height: `${det.h}%`,
                      }}
                      className="group absolute rounded-xl border-2 border-magida-orange/85 bg-magida-orange/[0.08] hover:bg-magida-orange/20 transition-all text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    >
                      <span className="absolute -top-3 left-2 inline-flex items-center gap-1.5 rounded-full bg-obsidian-950/95 border border-magida-orange/80 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-white shadow-lg whitespace-nowrap">
                        <span className="h-1.5 w-1.5 rounded-full bg-magida-orange" />
                        <span>{det.label}</span>
                        <span className="text-magida-orange-glow tabular">×{count}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Bottom Telemetry Strip */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 bg-obsidian-900 text-white">
                <div className="flex items-center gap-3">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-magida-red/20 border border-magida-red/40 text-magida-orange-glow">
                    <Camera size={15} />
                  </span>
                  <div>
                    <div className="text-xs font-semibold text-white">
                      {copy.product.vision.modes[visionMode].summary}
                    </div>
                    <div className="text-[11px] text-white/50">{copy.product.vision.tapHint}</div>
                  </div>
                </div>
                <div className="rounded-xl bg-white/[0.06] border border-white/10 px-3 py-1.5 text-right">
                  <div className="font-mono text-[9px] uppercase tracking-wider text-white/45">
                    {copy.product.vision.detectedCount}
                  </div>
                  <div className="font-display font-extrabold text-base tabular text-magida-orange-glow">
                    {totalVisionUnits}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-5 order-1 lg:order-2 space-y-5">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-magida-red">
              {copy.product.vision.tag}
            </span>
            <h3 className="font-display font-bold text-3xl sm:text-4xl leading-[1.08] text-ink-950">
              {copy.product.vision.title}
            </h3>
            <p className="text-[15px] leading-relaxed text-ink-600">{copy.product.vision.body}</p>
            <ul className="space-y-2.5 pt-1">
              {copy.product.vision.points.map((pt, i) => (
                <li key={i} className="flex items-start gap-2.5 text-sm text-ink-800">
                  <CheckCircle2 size={16} className="text-magida-orange-deep shrink-0 mt-0.5" />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* =====================================================================
            MODULE C — BUSINESS PREDICTIONS & INTERACTIVE WHAT-IF SIMULATOR
           ===================================================================== */}
        <div className="editorial-card rounded-[2.25rem] p-6 sm:p-10">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
            <div className="lg:col-span-5 space-y-5">
              <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-magida-red">
                {copy.product.predictions.tag}
              </span>
              <h3 className="font-display font-bold text-3xl sm:text-4xl leading-[1.08] text-ink-950">
                {copy.product.predictions.title}
              </h3>
              <p className="text-[15px] leading-relaxed text-ink-600">
                {copy.product.predictions.body}
              </p>

              {/* What-If Interactive Sliders */}
              <div className="rounded-2xl bg-alabaster-100 border border-ink-950/[0.07] p-4 sm:p-5 space-y-4">
                <div className="flex items-center gap-2 text-xs font-bold text-ink-950">
                  <SlidersHorizontal size={14} className="text-magida-red" />
                  <span>{copy.product.predictions.simHeading}</span>
                </div>

                <label className="block space-y-1.5">
                  <div className="flex justify-between text-xs font-medium text-ink-800">
                    <span>{copy.product.predictions.sliderMargin}</span>
                    <span className="font-mono font-semibold text-magida-red tabular">+{marginBoost}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    value={marginBoost}
                    onChange={(e) => setMarginBoost(Number(e.target.value))}
                    className="w-full accent-[#D91E2A]"
                  />
                </label>

                <label className="block space-y-1.5">
                  <div className="flex justify-between text-xs font-medium text-ink-800">
                    <span>{copy.product.predictions.sliderStockout}</span>
                    <span className="font-mono font-semibold text-magida-orange-deep tabular">{stockoutRecover}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={stockoutRecover}
                    onChange={(e) => setStockoutRecover(Number(e.target.value))}
                    className="w-full accent-[#FF7A1A]"
                  />
                </label>

                <label className="block space-y-1.5">
                  <div className="flex justify-between text-xs font-medium text-ink-800">
                    <span>{copy.product.predictions.sliderExpense}</span>
                    <span className="font-mono font-semibold text-ink-950 tabular">-{expenseTrim}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={15}
                    value={expenseTrim}
                    onChange={(e) => setExpenseTrim(Number(e.target.value))}
                    className="w-full accent-[#14110F]"
                  />
                </label>
              </div>
            </div>

            <div className="lg:col-span-7 space-y-5">
              {/* Horizon Selector & Live Health Score */}
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="inline-flex items-center gap-1 rounded-full bg-alabaster-150 p-1">
                  {([7, 30, 90] as const).map((h) => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => setHorizon(h)}
                      className={`rounded-full px-3.5 py-1.5 font-mono text-xs font-semibold transition-all ${
                        horizon === h
                          ? 'bg-ink-950 text-white shadow-sm'
                          : 'text-ink-600 hover:text-ink-950'
                      }`}
                    >
                      {h}D
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-4">
                  <div className="text-right">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-ink-400">
                      {copy.product.predictions.projectedNet}
                    </div>
                    <div className="font-display font-extrabold text-xl text-magida-red tabular">
                      +{forecastSeries.netDeltaPct}%
                    </div>
                  </div>
                  <div className="h-9 w-px bg-ink-950/10" />
                  <div className="text-right">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-ink-400">
                      {copy.product.predictions.healthLabel}
                    </div>
                    <div className="font-display font-extrabold text-xl text-ink-950 tabular">
                      {forecastSeries.healthScore}
                      <span className="text-xs font-medium text-ink-400"> / 100</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Confidence-Band SVG Chart */}
              <div className="rounded-3xl bg-obsidian-950 p-5 sm:p-6 text-white">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-[11px] font-mono">
                  <span className="text-white/60">CONFIDENCE BAND · {horizon}D HORIZON</span>
                  <div className="flex items-center gap-4">
                    <span className="inline-flex items-center gap-1.5 text-magida-orange-glow">
                      <span className="h-2 w-2 rounded-full bg-magida-orange" />
                      {copy.product.predictions.expected}
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-white/50">
                      <span className="h-2 w-2 rounded-full bg-magida-red/60" />
                      {copy.product.predictions.conservative}–{copy.product.predictions.optimistic}
                    </span>
                  </div>
                </div>

                <svg viewBox="0 0 420 180" className="w-full h-auto" aria-label="Business forecast confidence band chart">
                  <defs>
                    <linearGradient id="band-fill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#FF7A1A" stopOpacity="0.34" />
                      <stop offset="100%" stopColor="#D91E2A" stopOpacity="0.06" />
                    </linearGradient>
                    <linearGradient id="line-grad" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#D91E2A" />
                      <stop offset="55%" stopColor="#FF7A1A" />
                      <stop offset="100%" stopColor="#FFD28A" />
                    </linearGradient>
                  </defs>
                  {[40, 80, 120, 155].map((y) => (
                    <line key={y} x1="20" y1={y} x2="400" y2={y} stroke="rgba(255,255,255,0.08)" strokeDasharray="3 4" />
                  ))}
                  <path d={forecastSeries.bandPath} fill="url(#band-fill)" />
                  <path
                    d={forecastSeries.lineExpected}
                    fill="none"
                    stroke="url(#line-grad)"
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>

                <p className="mt-3 text-xs text-white/55">{copy.product.predictions.zReportNote}</p>
              </div>
            </div>
          </div>
        </div>

        {/* =====================================================================
            MODULE D — UNIFIED SUITE (PURCHASING, DUES, MULTI-STORE, 5 LANGUAGES)
           ===================================================================== */}
        <div className="space-y-8">
          <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-5">
            <div className="space-y-2 max-w-xl">
              <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-magida-red">
                {copy.product.suite.tag}
              </span>
              <h3 className="font-display font-bold text-3xl sm:text-4xl text-ink-950">
                {copy.product.suite.title}
              </h3>
            </div>

            {/* Interactive Pill Tab Switcher */}
            <div className="flex flex-wrap xl:flex-nowrap gap-2 shrink-0">
              {copy.product.suite.tabs.map((tab) => {
                const Icon =
                  tab.id === 'purchasing'
                    ? Truck
                    : tab.id === 'dues'
                      ? Users
                      : tab.id === 'multistore'
                        ? Store
                        : Globe2;
                const active = suiteTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSuiteTab(tab.id)}
                    className={`inline-flex items-center gap-2 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold transition-all ${
                      active
                        ? 'bg-ink-950 text-white shadow-sm'
                        : 'bg-white text-ink-600 border border-ink-950/10 hover:border-magida-red/35'
                    }`}
                  >
                    <Icon size={14} className={active ? 'text-magida-orange-glow' : 'text-ink-400'} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="editorial-card rounded-[2.25rem] p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-6 space-y-5">
              <h4 className="font-display font-bold text-2xl sm:text-3xl leading-tight text-ink-950">
                {activeSuite.headline}
              </h4>
              <p className="text-[15px] leading-relaxed text-ink-600">{activeSuite.body}</p>
              <ul className="space-y-2.5 pt-1">
                {activeSuite.bullets.map((b, i) => (
                  <li key={i} className="flex items-start gap-2.5 text-sm text-ink-800">
                    <CheckCircle2 size={16} className="text-magida-red shrink-0 mt-0.5" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Right Contextual Interactive Preview */}
            <div className="lg:col-span-6">
              {suiteTab === 'languages' ? (
                <div className="rounded-3xl bg-obsidian-950 p-5 sm:p-6 text-white space-y-4">
                  <p className="text-xs text-white/60">{copy.product.suite.langPreviewHint}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {copy.product.suite.langSamples.map((ls, idx) => (
                      <button
                        key={ls.code}
                        type="button"
                        onClick={() => setSelectedSampleLang(idx)}
                        className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-all ${
                          selectedSampleLang === idx
                            ? 'bg-gradient-to-r from-magida-red to-magida-orange text-white'
                            : 'bg-white/[0.06] text-white/65 hover:text-white'
                        }`}
                      >
                        {ls.name}
                      </button>
                    ))}
                  </div>
                  <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-4 space-y-3">
                    <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-magida-orange-glow">
                      <span>{activeLangSample.name}</span>
                      <span>{activeLangSample.region}</span>
                    </div>
                    <div className="font-display font-bold text-lg text-white">
                      {activeLangSample.greeting}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
                      <span className="inline-flex items-center gap-1.5 text-xs text-white/65">
                        <WifiOff size={13} className="text-magida-orange" />
                        {activeLangSample.offlineBadge}
                      </span>
                      <span className="rounded-full bg-magida-red px-3.5 py-1 text-xs font-semibold text-white">
                        {activeLangSample.cta}
                      </span>
                    </div>
                  </div>
                </div>
              ) : suiteTab === 'purchasing' ? (
                <div className="rounded-3xl bg-obsidian-950 p-5 sm:p-6 text-white space-y-3.5">
                  <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-magida-orange-glow">
                    <span>FORECAST REORDER ENGINE</span>
                    <span>velocity × lead_time × 1.5</span>
                  </div>
                  {[
                    { sku: 'Refined Cooking Oil 1L', stock: '4 pcs left', horizon: '0.6 days', qty: '115 pcs', supplier: 'Supplier Group A', sev: 'CRITICAL' },
                    { sku: 'Parboiled Rice 25kg', stock: '7 bags left', horizon: '1.8 days', qty: '40 bags', supplier: 'Supplier Group A', sev: 'URGENT' },
                    { sku: 'Sparkling Water Pack × 6', stock: '18 packs left', horizon: '3.1 days', qty: '60 packs', supplier: 'Beverage Depot B', sev: 'PLANNED' },
                  ].map((row) => (
                    <div key={row.sku} className="rounded-2xl bg-white/[0.04] border border-white/10 p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white truncate">{row.sku}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-white/55">
                          {row.stock} · runs out in {row.horizon} · {row.supplier}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="inline-block rounded-full bg-magida-red/25 border border-magida-red/40 px-2 py-0.5 font-mono text-[9px] text-rose-200">
                          {row.sev}
                        </span>
                        <div className="mt-1 font-mono text-xs font-bold text-magida-orange-glow">{row.qty}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : suiteTab === 'dues' ? (
                <div className="rounded-3xl bg-obsidian-950 p-5 sm:p-6 text-white space-y-3.5">
                  <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-magida-orange-glow">
                    <span>RECEIVABLES & WHATSAPP CAMPAIGNS</span>
                    <span>wa.me DEEP LINKS</span>
                  </div>
                  {[
                    { name: 'Wholesale Client · Bonapriso', segment: 'VIP', balance: '245,000 XAF', note: 'Partial paid · 14d overdue' },
                    { name: 'Depot Akwa Express', segment: 'AT RISK', balance: '180,000 XAF', note: 'Quiet 34 days · Reminder ready' },
                    { name: 'Supplier Payable · AgroDist', segment: 'PAYABLE', balance: '310,000 XAF', note: 'From scanned invoice #INV-409' },
                  ].map((row) => (
                    <div key={row.name} className="rounded-2xl bg-white/[0.04] border border-white/10 p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-white truncate">{row.name}</span>
                          <span className="rounded-full bg-magida-orange/20 border border-magida-orange/40 px-2 py-0.5 font-mono text-[9px] text-magida-orange-glow">
                            {row.segment}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-white/55">{row.note}</div>
                      </div>
                      <div className="font-mono text-xs font-bold tabular text-white shrink-0">{row.balance}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-3xl bg-obsidian-950 p-5 sm:p-6 text-white space-y-3.5">
                  <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-magida-orange-glow">
                    <span className="inline-flex items-center gap-1.5">
                      <Layers size={12} /> STORE SWITCHER · STRICT store_id ISOLATION
                    </span>
                    <span>3 BRANCHES</span>
                  </div>
                  {[
                    { branch: 'Flagship Supermarket — Douala', role: 'Admin', status: 'Active Branch', sync: 'Synced' },
                    { branch: 'Wholesale Annex — Yaoundé', role: 'Admin', status: 'Ready', sync: 'Synced' },
                    { branch: 'Distribution Depot — Bafoussam', role: 'Admin', status: 'Ready', sync: 'Local LAN' },
                  ].map((b, i) => (
                    <div
                      key={b.branch}
                      className={`rounded-2xl p-3.5 flex items-center justify-between gap-3 border ${
                        i === 0
                          ? 'bg-gradient-to-r from-magida-red/20 to-magida-orange/15 border-magida-orange/45'
                          : 'bg-white/[0.04] border-white/10'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white truncate">{b.branch}</div>
                        <div className="mt-0.5 font-mono text-[10px] text-white/55">
                          {b.role} · {b.status}
                        </div>
                      </div>
                      <span className="rounded-full bg-white/10 px-2.5 py-0.5 font-mono text-[10px] text-white/85 shrink-0">
                        {b.sync}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
