import React, { useRef, useState } from 'react';
import { Upload, Image as ImageIcon, Trash2, Check, Lock, AlertCircle, RefreshCw } from 'lucide-react';
import { readAndCompressImage } from '../lib/imageUtils';

interface ImageUploaderProps {
  value: string | null | undefined;
  onChange: (dataUrl: string | null) => void;
  disabled?: boolean;
  /** If true, user cannot replace or remove an existing image (seller permission rule) */
  cannotModifyExisting?: boolean;
  label?: string;
  maxDimension?: number;
  rounded?: string;
}

export function ImageUploader({
  value,
  onChange,
  disabled = false,
  cannotModifyExisting = false,
  label = 'Image du produit',
  maxDimension = 600,
  rounded = 'rounded-2xl',
}: ImageUploaderProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasExistingImage = Boolean(value);
  const isReadOnly = cannotModifyExisting && hasExistingImage;

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setLoading(true);
    setError(null);

    try {
      const compressedDataUrl = await readAndCompressImage(file, maxDimension);
      onChange(compressedDataUrl);
    } catch (err: any) {
      console.error('Image upload failed:', err);
      setError(err.message || 'Erreur de chargement de l\'image.');
    } finally {
      setLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  function handleClear() {
    if (isReadOnly || disabled) return;
    onChange(null);
  }

  return (
    <div className="space-y-2">
      {label && <label className="label block font-semibold">{label}</label>}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
        disabled={disabled || isReadOnly || loading}
        className="hidden"
      />

      {error && (
        <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-1.5 font-medium">
          <AlertCircle size={14} /> {error}
        </div>
      )}

      {value ? (
        <div className="relative group rounded-2xl overflow-hidden border border-slate-200 bg-slate-50 flex items-center justify-center p-2">
          <img
            src={value}
            alt="Preview"
            className={`w-full h-36 object-contain ${rounded}`}
          />

          {/* Action Overlay */}
          <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-2 p-2">
            {!isReadOnly && !disabled ? (
              <>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-xl bg-white text-slate-800 font-bold text-xs shadow hover:bg-slate-100 transition flex items-center gap-1"
                >
                  <RefreshCw size={14} /> Changer
                </button>
                <button
                  type="button"
                  onClick={handleClear}
                  className="px-3 py-1.5 rounded-xl bg-rose-600 text-white font-bold text-xs shadow hover:bg-rose-700 transition flex items-center gap-1"
                >
                  <Trash2 size={14} /> Supprimer
                </button>
              </>
            ) : (
              <span className="text-xs font-semibold text-white bg-black/50 px-3 py-1.5 rounded-xl border border-white/20 flex items-center gap-1.5">
                <Lock size={14} /> Image verrouillée (Seul l'admin peut modifier)
              </span>
            )}
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={disabled || loading}
          className={`w-full h-32 border-2 border-dashed rounded-2xl p-4 flex flex-col items-center justify-center text-center transition ${
            disabled
              ? 'bg-slate-100 border-slate-200 cursor-not-allowed opacity-60'
              : 'border-slate-300 hover:border-royal-500 bg-slate-50 hover:bg-royal-50/30 text-slate-600'
          }`}
        >
          {loading ? (
            <div className="flex items-center gap-2 text-xs font-semibold text-royal-600">
              <RefreshCw size={20} className="animate-spin" /> Traitement de l'image…
            </div>
          ) : (
            <>
              <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 text-royal-600 flex items-center justify-center mb-1.5 shadow-sm">
                <Upload size={20} />
              </div>
              <span className="text-xs font-bold text-slate-800">
                Cliquez pour choisir une photo locale
              </span>
              <span className="text-[11px] text-slate-400 mt-0.5">
                PNG, JPG, WEBP depuis votre appareil
              </span>
            </>
          )}
        </button>
      )}

      {isReadOnly && (
        <p className="text-[11px] text-amber-700 font-medium flex items-center gap-1">
          <Lock size={12} /> Image existante — Seul l'administrateur peut la modifier ou la supprimer.
        </p>
      )}
    </div>
  );
}
