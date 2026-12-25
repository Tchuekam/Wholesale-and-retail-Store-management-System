import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  QrCode,
  Phone,
  Check,
  Copy,
  X,
  Smartphone,
  AlertTriangle,
  Download,
  CreditCard,
  Loader2,
  Zap,
  ExternalLink,
  RefreshCw,
  CheckCircle2,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatMoney } from '../lib/format';
import { useT } from '../lib/i18n';
import {
  buildMomoUssdAndQr,
  downloadQrPng,
  downloadQrSvg,
  QR_BACKGROUND,
  QR_FOREGROUND,
} from '../lib/qr';

type CopyState = 'idle' | 'copied' | 'failed';

interface MoMoQRCodeProps {
  provider: 'momo' | 'om' | 'card';
  amount: number;
  merchantNumber?: string | null;
  storeName?: string;
  currency?: string;
  customerPhone?: string;
  customerName?: string;
  onClose: () => void;
  onConfirmPayment: (paymentReference?: string) => void;
}

interface GatewayStatusInfo {
  active: boolean;
  mode: 'sandbox' | 'live' | null;
  operators?: { code: string; label: string; status: string }[];
}

export function MoMoQRCode({
  provider,
  amount,
  merchantNumber,
  storeName,
  currency = 'XAF',
  customerPhone = '',
  customerName = '',
  onClose,
  onConfirmPayment,
}: MoMoQRCodeProps) {
  const t = useT();
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const [exportStatus, setExportStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [paymentRef, setPaymentRef] = useState('');
  const [confirmedSms, setConfirmedSms] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);

  // Live Mercy Pay Gateway state
  const [gwInfo, setGwInfo] = useState<GatewayStatusInfo | null>(null);
  const [modeTab, setModeTab] = useState<'live' | 'manual'>(provider === 'card' ? 'live' : 'manual');
  const [payerPhone, setPayerPhone] = useState(customerPhone || '');
  const [initiating, setInitiating] = useState(false);
  const [gwError, setGwError] = useState<string | null>(null);
  const [activeGatewayId, setActiveGatewayId] = useState<string | null>(null);
  const [activeCheckoutUrl, setActiveCheckoutUrl] = useState<string | null>(null);
  const [gwTxStatus, setGwTxStatus] = useState<'idle' | 'pending' | 'processing' | 'succeeded' | 'failed'>('idle');
  const [pollingNow, setPollingNow] = useState(false);
  const confirmedRef = useRef(false);
  const mountedRef = useRef(true);
  const pollInFlightRef = useRef(false);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = null;
      }
    };
  }, []);

  const isCard = provider === 'card';
  const isMTN = provider === 'momo';
  const providerName = isCard
    ? t('mercy.cardGatewayTitle')
    : isMTN
      ? 'MTN Mobile Money'
      : 'Orange Money';

  const roundedAmount = Math.max(0, Math.round(Number(amount) || 0));

  const qrResult = useMemo(
    () => (isCard ? { ok: false as const, reason: 'not-configured' as const } : buildMomoUssdAndQr(provider, merchantNumber, amount)),
    [isCard, provider, merchantNumber, amount]
  );

  // Check if Mercy Pay is active online; default into Live tab when available
  useEffect(() => {
    let alive = true;
    api
      .get<GatewayStatusInfo>('/payments/status', { timeout: 3500, noRetry: true })
      .then((res) => {
        if (!alive) return;
        setGwInfo(res);
        if (res?.active) {
          setModeTab('live');
        }
      })
      .catch(() => {
        if (alive) setGwInfo({ active: false, mode: null });
      });
    return () => {
      alive = false;
    };
  }, []);

  const pollGatewayStatus = useCallback(
    async (gatewayId: string) => {
      if (!gatewayId || confirmedRef.current || pollInFlightRef.current || !mountedRef.current) return;
      pollInFlightRef.current = true;
      setPollingNow(true);
      try {
        const res = await api.get<{
          status: string;
          payment_id?: string;
          failure_reason?: string | null;
        }>(`/payments/transactions/${encodeURIComponent(gatewayId)}/status`, { timeout: 10_000, noRetry: true });
        if (!mountedRef.current) return;
        if (res.status === 'succeeded') {
          setGwTxStatus('succeeded');
          if (!confirmedRef.current) {
            confirmedRef.current = true;
            confirmTimerRef.current = window.setTimeout(() => {
              if (mountedRef.current) onConfirmPayment(res.payment_id || gatewayId);
            }, 650);
          }
        } else if (res.status === 'failed' || res.status === 'cancelled' || res.status === 'expired') {
          setGwTxStatus('failed');
          setGwError(res.failure_reason || t('mercy.paymentFailed'));
        } else {
          setGwTxStatus('processing');
        }
      } catch {
        // Keep polling gracefully on transient hiccups
      } finally {
        pollInFlightRef.current = false;
        if (mountedRef.current) setPollingNow(false);
      }
    },
    [onConfirmPayment, t]
  );

  // Auto-poll active Mercy Pay charge / checkout session every 2.5s
  useEffect(() => {
    if (!activeGatewayId || gwTxStatus === 'succeeded' || gwTxStatus === 'failed') return;
    const timer = window.setInterval(() => {
      void pollGatewayStatus(activeGatewayId);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [activeGatewayId, gwTxStatus, pollGatewayStatus]);

  async function handleDirectUssdPush(e: React.FormEvent) {
    e.preventDefault();
    if (initiating || isCard) return;
    if (!payerPhone.trim()) {
      setGwError(t('mercy.customerPhonePlaceholder'));
      return;
    }
    setInitiating(true);
    setGwError(null);
    setActiveCheckoutUrl(null);
    try {
      const res = await api.post<{
        ok: boolean;
        transaction: { gateway_id: string; status: string };
      }>(
        '/payments/charge',
        {
          amount: roundedAmount,
          currency,
          country: 'CMR',
          provider: isMTN ? 'MTN_MOMO_CMR' : 'ORANGE_CMR',
          phone: payerPhone.trim(),
          payer_name: customerName || undefined,
          description: `${storeName || 'MAGIDA'} POS Sale`,
        },
        { timeout: 18_000, noRetry: true }
      );
      const gid = res.transaction.gateway_id;
      setActiveGatewayId(gid);
      if (res.transaction.status === 'succeeded') {
        setGwTxStatus('succeeded');
        confirmedRef.current = true;
        confirmTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) onConfirmPayment(gid);
        }, 650);
      } else {
        setGwTxStatus('pending');
      }
    } catch (err: any) {
      setGwError(err?.message || t('mercy.paymentFailed'));
    } finally {
      setInitiating(false);
    }
  }

  async function handleStartHostedCheckout() {
    if (initiating) return;
    setInitiating(true);
    setGwError(null);
    try {
      const res = await api.post<{
        ok: boolean;
        checkout_url: string;
        transaction: { gateway_id: string };
      }>(
        '/payments/checkout-session',
        {
          amount: roundedAmount,
          currency,
          description: `${storeName || 'MAGIDA'} POS Checkout`,
          payer_name: customerName || undefined,
          payer_phone: payerPhone.trim() || undefined,
          preferred_payment_method: isCard ? 'card' : 'mobile_money',
        },
        { timeout: 18_000, noRetry: true }
      );
      setActiveGatewayId(res.transaction.gateway_id);
      setActiveCheckoutUrl(res.checkout_url);
      setGwTxStatus('pending');
    } catch (err: any) {
      setGwError(err?.message || t('mercy.paymentFailed'));
    } finally {
      setInitiating(false);
    }
  }

  async function copyUSSD() {
    if (!qrResult.ok) return;
    try {
      await navigator.clipboard.writeText(qrResult.ussdCode);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    setTimeout(() => setCopyState('idle'), 2500);
  }

  async function handleDownloadPng() {
    if (!svgRef.current || !qrResult.ok) return;
    const ok = await downloadQrPng(svgRef.current, `magida-${provider}-${qrResult.roundedAmount}.png`);
    setExportStatus({ ok, text: ok ? t('qr.pngSaved') : t('qr.exportFailed') });
    setTimeout(() => setExportStatus(null), 2000);
  }

  function handleDownloadSvg() {
    if (!svgRef.current || !qrResult.ok) return;
    const ok = downloadQrSvg(svgRef.current, `magida-${provider}-${qrResult.roundedAmount}.svg`);
    setExportStatus({ ok, text: ok ? t('qr.svgSaved') : t('qr.exportFailed') });
    setTimeout(() => setExportStatus(null), 2000);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
      <div className="card max-w-md w-full max-h-[92dvh] flex flex-col overflow-hidden shadow-float">
        {/* Header Branding */}
        <div
          className={`shrink-0 p-4 flex items-center justify-between ${
            isCard
              ? 'bg-stone-900 text-white'
              : isMTN
                ? 'bg-amber-400 text-ink-900'
                : 'bg-orange-500 text-ink-900'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${isCard ? 'bg-white/15' : 'bg-white/35'}`}>
              {isCard ? <CreditCard size={20} /> : <Smartphone size={20} />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="font-display font-extrabold text-base sm:text-lg leading-tight truncate">
                  {providerName}
                </h3>
                {gwInfo?.active && gwInfo.mode === 'sandbox' && (
                  <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold uppercase bg-black/20">
                    {t('mercy.modeSandbox')}
                  </span>
                )}
              </div>
              {storeName && (
                <p className={`text-[11px] font-medium truncate ${isCard ? 'text-white/75' : 'text-ink-900/75'}`}>
                  {storeName}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-black/10 hover:bg-black/20 flex items-center justify-center transition active:scale-95 shrink-0"
            aria-label={t('common.close')}
          >
            <X size={16} />
          </button>
        </div>

        {/* Mode Switcher when Mercy Pay is active for Mobile Money */}
        {!isCard && gwInfo?.active && (
          <div className="shrink-0 px-4 pt-3">
            <div className="grid grid-cols-2 p-1 rounded-xl bg-stone-100 dark:bg-stone-800 gap-1">
              <button
                type="button"
                onClick={() => setModeTab('live')}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition ${
                  modeTab === 'live'
                    ? 'bg-white dark:bg-stone-900 text-ink-900 dark:text-ink-50 shadow-sm'
                    : 'text-stone-500 hover:text-ink-900'
                }`}
              >
                <Zap size={12} className="text-emerald-600" />
                <span>{t('mercy.tabLive')}</span>
              </button>
              <button
                type="button"
                onClick={() => setModeTab('manual')}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition ${
                  modeTab === 'manual'
                    ? 'bg-white dark:bg-stone-900 text-ink-900 dark:text-ink-50 shadow-sm'
                    : 'text-stone-500 hover:text-ink-900'
                }`}
              >
                <QrCode size={12} />
                <span>{t('mercy.tabManual')}</span>
              </button>
            </div>
          </div>
        )}

        {/* Modal Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-3.5 text-center">
          {/* Amount banner */}
          {(modeTab === 'live' || isCard) && (
            <div className="bg-stone-50 border border-stone-200/80 rounded-2xl p-2.5 inline-block w-full">
              <span className="text-[11px] uppercase font-bold tracking-wider text-stone-500 block mb-0.5">
                {t('momo.amountToPay')}
              </span>
              <span className="font-display font-black text-xl sm:text-2xl text-ink-900 tabular-nums">
                {formatMoney(roundedAmount)}
              </span>
            </div>
          )}

          {/* LIVE MERCY PAY FLOW */}
          {(modeTab === 'live' || isCard) ? (
            <div className="space-y-3.5">
              {gwError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-start gap-2 text-left">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>{gwError}</span>
                </div>
              )}

              {gwTxStatus === 'succeeded' ? (
                <div className="py-5 flex flex-col items-center gap-2 text-emerald-700">
                  <CheckCircle2 size={42} />
                  <p className="font-display font-bold text-base">{t('mercy.paymentSucceeded')}</p>
                  <span className="font-mono text-xs text-stone-500">{activeGatewayId}</span>
                </div>
              ) : activeCheckoutUrl ? (
                <div className="space-y-3">
                  <div className="p-2.5 bg-white rounded-2xl border-2 border-stone-200 shadow-md inline-flex items-center justify-center">
                    <QRCodeSVG
                      value={activeCheckoutUrl}
                      size={192}
                      level="M"
                      includeMargin={true}
                      marginSize={4}
                      bgColor={QR_BACKGROUND}
                      fgColor={QR_FOREGROUND}
                    />
                  </div>
                  <p className="text-xs text-stone-600 leading-relaxed">{t('mercy.hostedCheckoutHint')}</p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <a
                      href={activeCheckoutUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-primary text-xs !py-2 !px-3.5"
                    >
                      <ExternalLink size={13} />
                      <span>{t('mercy.openCheckout')}</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(activeCheckoutUrl).catch(() => {});
                        setCopyState('copied');
                        setTimeout(() => setCopyState('idle'), 2000);
                      }}
                      className="btn-secondary text-xs !py-2 !px-3 rounded-full"
                    >
                      <Copy size={13} />
                      <span>{copyState === 'copied' ? t('momo.copied') : t('agent.copy')}</span>
                    </button>
                  </div>
                  <div className="flex items-center justify-center gap-2 text-xs text-stone-500 pt-1">
                    <Loader2 size={13} className="animate-spin text-emerald-600" />
                    <span>{t('mercy.waitingApproval')}</span>
                    <button
                      type="button"
                      onClick={() => activeGatewayId && void pollGatewayStatus(activeGatewayId)}
                      disabled={pollingNow}
                      className="text-emerald-700 font-bold underline ml-1"
                    >
                      {t('mercy.checkNow')}
                    </button>
                  </div>
                </div>
              ) : activeGatewayId && (gwTxStatus === 'pending' || gwTxStatus === 'processing') ? (
                <div className="py-4 space-y-3">
                  <div className="w-12 h-12 mx-auto rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600">
                    <Loader2 size={24} className="animate-spin" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-ink-900">{t('mercy.waitingApproval')}</p>
                    <p className="text-xs font-mono text-stone-500">{payerPhone} · {activeGatewayId}</p>
                  </div>
                  <div className="flex justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void pollGatewayStatus(activeGatewayId)}
                      disabled={pollingNow}
                      className="btn-secondary text-xs !py-2 !px-3.5 rounded-full"
                    >
                      <RefreshCw size={12} className={pollingNow ? 'animate-spin' : ''} />
                      <span>{t('mercy.checkNow')}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {!isCard && (
                    <form onSubmit={handleDirectUssdPush} className="space-y-3 text-left">
                      <div>
                        <label className="label">{t('mercy.customerPhoneLabel')}</label>
                        <input
                          type="tel"
                          inputMode="tel"
                          value={payerPhone}
                          onChange={(e) => setPayerPhone(e.target.value)}
                          placeholder={t('mercy.customerPhonePlaceholder')}
                          className="input font-mono text-sm"
                          autoFocus
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={initiating || roundedAmount < 100}
                        className="btn-primary w-full"
                      >
                        {initiating ? <Loader2 size={15} className="animate-spin" /> : <Zap size={15} />}
                        <span>{initiating ? t('mercy.sendingPrompt') : t('mercy.sendPrompt')}</span>
                      </button>
                    </form>
                  )}

                  <div className={!isCard ? 'pt-2 border-t border-stone-200/70' : ''}>
                    {isCard && gwInfo && !gwInfo.active ? (
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium leading-relaxed">
                        {t('mercy.cardNotConfigured')}
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={initiating || roundedAmount < 100}
                        onClick={() => void handleStartHostedCheckout()}
                        className={isCard ? 'btn-primary w-full' : 'btn-secondary w-full text-xs rounded-full'}
                      >
                        {initiating ? <Loader2 size={14} className="animate-spin" /> : <QrCode size={14} />}
                        <span>{isCard ? t('mercy.cardGatewayBtn') : t('mercy.hostedCheckoutBtn')}</span>
                      </button>
                    )}
                  </div>
                </>
              )}

              <button
                type="button"
                onClick={onClose}
                className="w-full py-1.5 text-xs font-semibold text-stone-500 hover:text-stone-700 transition"
              >
                {t('common.cancel')}
              </button>
            </div>
          ) : !qrResult.ok ? (
            /* Dead end on purpose: with no valid merchant number or valid positive amount,
               the sale must not be closeable as "paid" via manual QR from here. */
            <div className="flex flex-col items-center gap-3 py-3">
              <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center">
                <AlertTriangle size={28} className="text-amber-600" />
              </div>
              <div className="space-y-1">
                <h4 className="font-display font-bold text-base text-ink-900 leading-snug">
                  {qrResult.reason === 'invalid-amount'
                    ? t('momo.invalidAmountTitle')
                    : qrResult.reason === 'invalid-phone'
                      ? t('momo.invalidPhoneTitle', { provider: providerName })
                      : t('momo.notConfiguredTitle', { provider: providerName })}
                </h4>
                <p className="text-xs text-stone-600 leading-relaxed">
                  {qrResult.reason === 'invalid-amount'
                    ? t('momo.invalidAmountBody')
                    : qrResult.reason === 'invalid-phone'
                      ? t('momo.invalidPhoneBody', { provider: providerName })
                      : t('momo.notConfiguredBody', { provider: providerName })}
                </p>
              </div>
              <button type="button" onClick={onClose} className="btn-primary w-full mt-1">
                {t('common.close')}
              </button>
            </div>
          ) : (
            <>
              <div className="bg-stone-50 border border-stone-200/80 rounded-2xl p-2.5 inline-block w-full">
                <span className="text-[11px] uppercase font-bold tracking-wider text-stone-500 block mb-0.5">
                  {t('momo.amountToPay')}
                </span>
                <span className="font-display font-black text-xl sm:text-2xl text-ink-900 tabular-nums">
                  {formatMoney(qrResult.roundedAmount)}
                </span>
                <div className="mt-2 pt-2 border-t border-stone-200/70">
                  <span className="text-[10px] uppercase font-bold tracking-wider text-stone-500 block mb-0.5">
                    {t('momo.payTo')}
                  </span>
                  <span className="font-mono font-bold text-sm text-ink-900 tracking-wide tabular-nums select-all">
                    {(merchantNumber ?? '').trim()}
                  </span>
                </div>
              </div>

              <div className="flex flex-col items-center justify-center">
                <div className="p-2 bg-white rounded-2xl border-2 border-stone-200 shadow-md inline-flex items-center justify-center">
                  <QRCodeSVG
                    ref={svgRef}
                    value={qrResult.qrPayload}
                    size={192}
                    level="M"
                    includeMargin={true}
                    marginSize={4}
                    bgColor={QR_BACKGROUND}
                    fgColor={QR_FOREGROUND}
                    title={t('momo.qrTitle', { provider: providerName })}
                  />
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadPng}
                    aria-label={t('qr.downloadAs', { format: 'PNG' })}
                    className="text-[11px] font-semibold text-stone-600 hover:text-ink-900 bg-stone-100 hover:bg-stone-200 px-2.5 py-1 rounded-lg flex items-center gap-1 transition"
                  >
                    <Download size={12} /> PNG
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadSvg}
                    aria-label={t('qr.downloadAs', { format: 'SVG' })}
                    className="text-[11px] font-semibold text-stone-600 hover:text-ink-900 bg-stone-100 hover:bg-stone-200 px-2.5 py-1 rounded-lg flex items-center gap-1 transition"
                  >
                    <Download size={12} /> SVG
                  </button>
                </div>
                {exportStatus && (
                  <span
                    role="status"
                    className={`text-[11px] font-semibold mt-1 ${exportStatus.ok ? 'text-success' : 'text-danger'}`}
                  >
                    {exportStatus.text}
                  </span>
                )}
                <p className="mt-1.5 text-[11px] text-stone-500 font-medium flex items-center gap-1">
                  <QrCode size={13} className="text-stone-500" />
                  {t('momo.scanHint')}
                </p>
              </div>

              <div className="bg-stone-50 rounded-xl p-3 border border-stone-200/60 text-left">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[11px] font-semibold text-stone-600 flex items-center gap-1">
                    <Phone size={12} className="text-stone-500" />
                    {t('momo.ussdLabel')}
                  </span>
                  <button
                    type="button"
                    onClick={copyUSSD}
                    className={`text-[11px] font-bold flex items-center gap-1 active:scale-95 ${
                      copyState === 'failed'
                        ? 'text-danger'
                        : 'text-royal-600 hover:text-royal-700'
                    }`}
                  >
                    {copyState === 'copied' ? (
                      <Check size={12} />
                    ) : copyState === 'failed' ? (
                      <AlertTriangle size={12} />
                    ) : (
                      <Copy size={12} />
                    )}
                    {copyState === 'copied'
                      ? t('momo.copied')
                      : copyState === 'failed'
                        ? t('momo.copyFailed')
                        : t('momo.copy')}
                  </button>
                </div>
                <div className="font-mono text-xs sm:text-sm font-bold bg-white px-2.5 py-1.5 rounded-lg border border-stone-200 text-ink-900 tracking-wide select-all text-center">
                  {qrResult.ussdCode}
                </div>
              </div>

              <div className="pt-1 space-y-2">
                <div className="flex items-start gap-1.5 text-left bg-amber-50/70 border border-amber-200/70 rounded-xl p-2">
                  <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                  <p className="text-[11px] font-medium text-amber-900 leading-snug">
                    {t('momo.confirmHint', { provider: providerName })}
                  </p>
                </div>

                <div className="text-left">
                  <input
                    type="text"
                    value={paymentRef}
                    onChange={(e) => setPaymentRef(e.target.value)}
                    placeholder={t('momo.referencePlaceholder')}
                    aria-label={t('momo.referencePlaceholder')}
                    maxLength={80}
                    className="input !py-2 !min-h-[38px] text-xs font-mono"
                  />
                </div>

                <label className="flex items-start gap-2 text-left cursor-pointer select-none px-1">
                  <input
                    type="checkbox"
                    checked={confirmedSms}
                    onChange={(e) => setConfirmedSms(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-stone-300 text-royal-600 focus:ring-royal-500"
                  />
                  <span className="text-[11px] font-semibold text-stone-700 leading-snug">
                    {t('momo.smsVerified', { provider: providerName })}
                  </span>
                </label>

                <button
                  type="button"
                  disabled={!confirmedSms}
                  onClick={() => onConfirmPayment(paymentRef.trim() || undefined)}
                  className="btn-primary w-full"
                >
                  <Check size={16} />
                  {t('momo.confirmPayment')}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full py-1.5 text-xs font-semibold text-stone-500 hover:text-stone-700 transition"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
