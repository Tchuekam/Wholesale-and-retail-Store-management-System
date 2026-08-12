import React, { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { QrCode, Phone, Check, Copy, X, Smartphone, ShieldCheck } from 'lucide-react';
import { formatMoney } from '../lib/format';
import { useT } from '../lib/i18n';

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
  const [copied, setCopied] = useState(false);

  const isMTN = provider === 'momo';
  const number = merchantNumber || (isMTN ? '670000000' : '690000000');
  const providerName = isMTN ? 'MTN Mobile Money' : 'Orange Money';
  const ussdCode = isMTN
    ? `*126*1*1*${number.replace(/\s+/g, '')}*${Math.round(amount)}#`
    : `*150*47*${number.replace(/\s+/g, '')}*${Math.round(amount)}#`;

  // Standard Cameroonian QR payload URI
  const qrPayload = isMTN
    ? `momo://pay?merchant=${encodeURIComponent(number)}&amount=${Math.round(amount)}&currency=XAF`
    : `om://pay?merchant=${encodeURIComponent(number)}&amount=${Math.round(amount)}&currency=XAF`;

  function copyUSSD() {
    navigator.clipboard.writeText(ussdCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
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
              <p className="text-[11px] text-white/80 font-medium truncate">
                {storeName || 'Paiement en magasin'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-black/20 hover:bg-black/40 text-white flex items-center justify-center transition active:scale-95 shrink-0"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Modal Body - Scrollable content area */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-3.5 text-center">
          {/* Amount Badge */}
          <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-2.5 inline-block w-full">
            <span className="text-[11px] uppercase font-bold tracking-wider text-slate-500 block mb-0.5">
              Montant à payer / Total Bill
            </span>
            <span className="font-display font-black text-xl sm:text-2xl text-slate-900 tabular-nums">
              {formatMoney(amount)}
            </span>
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
                  <QrCode size={14} /> Scanner pour payer
                </span>
              </div>
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500 font-medium flex items-center gap-1">
              <ShieldCheck size={13} className="text-emerald-600" />
              Scannez avec l'application Mobile Money
            </p>
          </div>

          {/* USSD Dial Code Option */}
          <div className="bg-slate-50 rounded-xl p-3 border border-slate-200/60 text-left">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-semibold text-slate-600 flex items-center gap-1">
                <Phone size={12} className="text-slate-500" />
                Code USSD rapide (Téléphone à touches):
              </span>
              <button
                onClick={copyUSSD}
                className="text-[11px] font-bold text-royal-600 hover:text-royal-700 flex items-center gap-1 active:scale-95"
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                {copied ? 'Copié!' : 'Copier'}
              </button>
            </div>
            <div className="font-mono text-xs sm:text-sm font-bold bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-900 tracking-wide select-all text-center">
              {ussdCode}
            </div>
          </div>

          {/* Action Buttons */}
          <div className="pt-1 space-y-1.5">
            <button
              onClick={onConfirmPayment}
              className={`w-full py-3 px-4 rounded-xl font-display font-bold text-white text-xs sm:text-sm shadow-md transition active:scale-[0.98] flex items-center justify-center gap-2 ${
                isMTN
                  ? 'bg-amber-600 hover:bg-amber-700 shadow-amber-500/20'
                  : 'bg-orange-600 hover:bg-orange-700 shadow-orange-500/20'
              }`}
            >
              <Check size={16} />
              Confirmer la vente (Paiement Reçu)
            </button>
            <button
              onClick={onClose}
              className="w-full py-1.5 text-xs font-semibold text-slate-500 hover:text-slate-700 transition"
            >
              Annuler / Retour
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
