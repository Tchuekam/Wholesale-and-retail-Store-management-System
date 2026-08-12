import React, { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { QrCode, Phone, Check, Copy, X, Smartphone, ArrowRight, ShieldCheck } from 'lucide-react';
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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
      <div className="card max-w-md w-full overflow-hidden shadow-2xl rounded-3xl border border-white/20 bg-white">
        {/* Header Branding */}
        <div
          className={`p-5 text-white flex items-center justify-between relative ${
            isMTN
              ? 'bg-gradient-to-r from-amber-500 via-yellow-500 to-amber-600'
              : 'bg-gradient-to-r from-orange-600 via-amber-600 to-orange-700'
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/20 backdrop-blur border border-white/30 flex items-center justify-center">
              <Smartphone size={22} className="text-white" />
            </div>
            <div>
              <h3 className="font-display font-extrabold text-lg text-white leading-tight">
                {providerName}
              </h3>
              <p className="text-xs text-white/80 font-medium">
                {storeName || 'Paiement en magasin'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-9 h-9 rounded-full bg-black/20 hover:bg-black/40 text-white flex items-center justify-center transition active:scale-95"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Content */}
        <div className="p-6 space-y-5 text-center">
          {/* Amount Badge */}
          <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-3 inline-block w-full">
            <span className="text-xs uppercase font-bold tracking-wider text-slate-500 block mb-1">
              Montant à payer / Total Bill
            </span>
            <span className="font-display font-black text-2xl text-slate-900 tabular-nums">
              {formatMoney(amount)}
            </span>
          </div>

          {/* QR Code Container */}
          <div className="flex flex-col items-center justify-center">
            <div className="p-4 bg-white rounded-3xl border-2 border-slate-100 shadow-lg relative group">
              <QRCodeSVG
                value={qrPayload}
                size={180}
                level="H"
                includeMargin={true}
                fgColor={isMTN ? '#d97706' : '#ea580c'}
              />
              <div className="absolute inset-0 bg-white/90 rounded-3xl flex items-center justify-center opacity-0 group-hover:opacity-100 transition duration-200">
                <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5 bg-slate-100 px-3 py-2 rounded-xl border">
                  <QrCode size={16} /> Scanner pour payer
                </span>
              </div>
            </div>
            <p className="mt-2.5 text-xs text-slate-500 font-medium flex items-center gap-1">
              <ShieldCheck size={14} className="text-emerald-600" />
              Scannez avec l'application Mobile Money
            </p>
          </div>

          {/* USSD Dial Code Option */}
          <div className="bg-slate-50 rounded-2xl p-3.5 border border-slate-200/60 text-left">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-semibold text-slate-600 flex items-center gap-1.5">
                <Phone size={13} className="text-slate-500" />
                Code USSD rapide (Téléphone à touches):
              </span>
              <button
                onClick={copyUSSD}
                className="text-[11px] font-bold text-royal-600 hover:text-royal-700 flex items-center gap-1 active:scale-95"
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                {copied ? 'Copié!' : 'Copier'}
              </button>
            </div>
            <div className="font-mono text-sm font-bold bg-white px-3 py-2 rounded-xl border border-slate-200 text-slate-900 tracking-wide select-all text-center">
              {ussdCode}
            </div>
          </div>

          {/* Action Buttons */}
          <div className="pt-2 space-y-2">
            <button
              onClick={onConfirmPayment}
              className={`w-full py-3.5 px-4 rounded-2xl font-display font-bold text-white shadow-lg transition active:scale-[0.98] flex items-center justify-center gap-2 ${
                isMTN
                  ? 'bg-amber-600 hover:bg-amber-700 shadow-amber-500/20'
                  : 'bg-orange-600 hover:bg-orange-700 shadow-orange-500/20'
              }`}
            >
              <Check size={18} />
              Confirmer la vente (Paiement Reçu)
            </button>
            <button
              onClick={onClose}
              className="w-full py-2.5 text-xs font-semibold text-slate-500 hover:text-slate-700 transition"
            >
              Annuler
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
