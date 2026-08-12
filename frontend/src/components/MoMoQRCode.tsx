import React, { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { QrCode, Phone, Check, Copy, X, Smartphone, AlertTriangle } from 'lucide-react';
import { formatMoney } from '../lib/format';
import { useT } from '../lib/i18n';

/**
 * UNVERIFIED. These merchant-payment menu paths are best-effort guesses, and they
 * move real money: dial both on a real MTN and a real Orange handset and confirm
 * the flow before a shop takes payments this way. Operators reorganise their USSD
 * menu trees without notice, so re-check whenever a shop reports a wrong prompt.
 * {number} = merchant MSISDN, {amount} = whole XAF.
 */
const USSD_TEMPLATES: Record<'momo' | 'om', string> = {
  momo: '*126*1*1*{number}*{amount}#',
  om: '*150*47*{number}*{amount}#',
};

type CopyState = 'idle' | 'copied' | 'failed';

interface MoMoQRCodeProps {
  provider: 'momo' | 'om';
  amount: number;
  merchantNumber?: string | null;
  storeName?: string;
  onClose: () => void;
  onConfirmPayment: () => void;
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

  const isMTN = provider === 'momo';
  const providerName = isMTN ? 'MTN Mobile Money' : 'Orange Money';

  // No fallback number: a placeholder MSISDN is somebody's real wallet.
  const dialDigits = (merchantNumber ?? '').replace(/\s+/g, '');
  const configured = dialDigits.length > 0;

  const ussdCode = USSD_TEMPLATES[provider]
    .replace('{number}', dialDigits)
    .replace('{amount}', String(Math.round(amount)));

  // A genuine operator merchant QR is EMVCo TLV and can only be issued by MTN or
  // Orange. This is only a dial shortcut: any phone camera reads a tel: URI and
  // opens the dialler pre-filled, so the customer does not mistype the number.
  const qrPayload = `tel:${ussdCode.replace(/#/g, '%23')}`;

  async function copyUSSD() {
    try {
      await navigator.clipboard.writeText(ussdCode);
      setCopyState('copied');
    } catch {
      // Insecure context or denied permission — never claim a copy that did not happen.
      setCopyState('failed');
    }
    setTimeout(() => setCopyState('idle'), 2500);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
      <div className="card max-w-md w-full max-h-[92vh] flex flex-col overflow-hidden shadow-2xl rounded-3xl border border-white/20 bg-white">
        {/* Header Branding - Fixed at top */}
        <div
          className={`shrink-0 p-4 sm:p-4 text-white flex items-center justify-between relative ${
            isMTN
              ? 'bg-gradient-to-r from-amber-500 via-yellow-500 to-amber-600'
              : 'bg-gradient-to-r from-orange-600 via-amber-600 to-orange-700'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white/20 backdrop-blur border border-white/30 flex items-center justify-center shrink-0">
              <Smartphone size={20} className="text-white" />
            </div>
            <div className="min-w-0">
              <h3 className="font-display font-extrabold text-base sm:text-lg text-white leading-tight truncate">
                {providerName}
              </h3>
              {storeName && (
                <p className="text-[11px] text-white/80 font-medium truncate">{storeName}</p>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-black/20 hover:bg-black/40 text-white flex items-center justify-center transition active:scale-95 shrink-0"
            aria-label={t('common.close')}
          >
            <X size={16} />
          </button>
        </div>

        {/* Modal Body - Scrollable content area */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-3.5 text-center">
          {!configured ? (
            /* Dead end on purpose: with no number there is nothing to pay into, so
               the sale must not be closeable as "paid" from here. */
            <div className="flex flex-col items-center gap-3 py-3">
              <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center">
                <AlertTriangle size={28} className="text-amber-600" />
              </div>
              <div className="space-y-1">
                <h4 className="font-display font-bold text-base text-slate-900 leading-snug">
                  {t('momo.notConfiguredTitle', { provider: providerName })}
                </h4>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {t('momo.notConfiguredBody', { provider: providerName })}
                </p>
              </div>
              <button
                onClick={onClose}
                className="w-full mt-1 py-3 px-4 rounded-xl font-display font-bold text-white text-xs sm:text-sm shadow-md transition active:scale-[0.98] bg-slate-800 hover:bg-slate-900 shadow-slate-500/20"
              >
                {t('common.close')}
              </button>
            </div>
          ) : (
            <>
              {/* Amount + the merchant number itself, which works with or without QR/USSD */}
              <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-2.5 inline-block w-full">
                <span className="text-[11px] uppercase font-bold tracking-wider text-slate-500 block mb-0.5">
                  {t('momo.amountToPay')}
                </span>
                <span className="font-display font-black text-xl sm:text-2xl text-slate-900 tabular-nums">
                  {formatMoney(amount)}
                </span>
                <div className="mt-2 pt-2 border-t border-slate-200/70">
                  <span className="text-[10px] uppercase font-bold tracking-wider text-slate-500 block mb-0.5">
                    {t('momo.payTo')}
                  </span>
                  <span className="font-mono font-bold text-sm text-slate-900 tracking-wide tabular-nums select-all">
                    {(merchantNumber ?? '').trim()}
                  </span>
                </div>
              </div>

              {/* QR Code Container */}
              <div className="flex flex-col items-center justify-center">
                <div className="p-3 bg-white rounded-2xl border-2 border-slate-100 shadow-md relative group">
                  <QRCodeSVG
                    value={qrPayload}
                    size={140}
                    level="H"
                    includeMargin={true}
                    fgColor={isMTN ? '#d97706' : '#ea580c'}
                  />
                  <div className="absolute inset-0 bg-white/90 rounded-2xl flex items-center justify-center opacity-0 group-hover:opacity-100 transition duration-200">
                    <span className="text-[11px] font-bold text-slate-700 flex items-center gap-1 bg-slate-100 px-2.5 py-1.5 rounded-lg border">
                      <QrCode size={14} /> {t('momo.scanToDial')}
                    </span>
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500 font-medium flex items-center gap-1">
                  <Phone size={14} className="text-slate-500" />
                  {t('momo.scanHint')}
                </p>
              </div>

              {/* USSD Dial Code Option */}
              <div className="bg-slate-50 rounded-xl p-3 border border-slate-200/60 text-left">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[11px] font-semibold text-slate-600 flex items-center gap-1">
                    <Phone size={12} className="text-slate-500" />
                    {t('momo.ussdLabel')}
                  </span>
                  <button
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
                <div className="font-mono text-xs sm:text-sm font-bold bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-900 tracking-wide select-all text-center">
                  {ussdCode}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="pt-1 space-y-1.5">
                <div className="flex items-start gap-1.5 text-left bg-amber-50/70 border border-amber-200/70 rounded-xl p-2">
                  <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                  <p className="text-[11px] font-medium text-amber-900 leading-snug">
                    {t('momo.confirmHint', { provider: providerName })}
                  </p>
                </div>
                <button
                  onClick={onConfirmPayment}
                  className={`w-full py-3 px-4 rounded-xl font-display font-bold text-white text-xs sm:text-sm shadow-md transition active:scale-[0.98] flex items-center justify-center gap-2 ${
                    isMTN
                      ? 'bg-amber-600 hover:bg-amber-700 shadow-amber-500/20'
                      : 'bg-orange-600 hover:bg-orange-700 shadow-orange-500/20'
                  }`}
                >
                  <Check size={16} />
                  {t('momo.confirmPayment')}
                </button>
                <button
                  onClick={onClose}
                  className="w-full py-1.5 text-xs font-semibold text-slate-500 hover:text-slate-700 transition"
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
