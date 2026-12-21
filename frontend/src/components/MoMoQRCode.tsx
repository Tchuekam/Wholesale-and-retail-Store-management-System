import React, { useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { QrCode, Phone, Check, Copy, X, Smartphone, AlertTriangle, Download } from 'lucide-react';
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
  provider: 'momo' | 'om';
  amount: number;
  merchantNumber?: string | null;
  storeName?: string;
  onClose: () => void;
  onConfirmPayment: (paymentReference?: string) => void;
}

export function MoMoQRCode({
  provider,
  amount,
  merchantNumber,
  storeName,
  onClose,
  onConfirmPayment,
}: MoMoQRCodeProps) {
  const t = useT();
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const [exportStatus, setExportStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [paymentRef, setPaymentRef] = useState('');
  const [confirmedSms, setConfirmedSms] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const isMTN = provider === 'momo';
  const providerName = isMTN ? 'MTN Mobile Money' : 'Orange Money';

  const qrResult = useMemo(
    () => buildMomoUssdAndQr(provider, merchantNumber, amount),
    [provider, merchantNumber, amount]
  );

  async function copyUSSD() {
    if (!qrResult.ok) return;
    try {
      await navigator.clipboard.writeText(qrResult.ussdCode);
      setCopyState('copied');
    } catch {
      // Insecure context or denied permission — never claim a copy that did not happen.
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
        {/* Header Branding - Fixed at top */}
        <div
          className={`shrink-0 p-4 text-ink-900 flex items-center justify-between ${
            isMTN ? 'bg-amber-400' : 'bg-orange-500'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white/35 flex items-center justify-center shrink-0">
              <Smartphone size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="font-display font-extrabold text-base sm:text-lg leading-tight truncate">
                {providerName}
              </h3>
              {storeName && (
                <p className="text-[11px] text-ink-900/75 font-medium truncate">{storeName}</p>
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

        {/* Modal Body - Scrollable content area */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-3.5 text-center">
          {!qrResult.ok ? (
            /* Dead end on purpose: with no valid merchant number or valid positive amount,
               the sale must not be closeable as "paid" via QR from here. */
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
              <button
                type="button"
                onClick={onClose}
                className="btn-primary w-full mt-1"
              >
                {t('common.close')}
              </button>
            </div>
          ) : (
            <>
              {/* Amount + the merchant number itself, which works with or without QR/USSD */}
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

              {/* High-contrast QR Code Container (21:1 contrast, never covered by hover overlay) */}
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

              {/* USSD Dial Code Option */}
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

              {/* Action Buttons — require explicit manual verification since USSD QR does not auto-verify settlement */}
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
