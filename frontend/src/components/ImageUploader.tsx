import React, { useRef, useState } from 'react';
import { Upload, Trash2, Lock, AlertCircle, RefreshCw } from 'lucide-react';
import { ImageReadError, readAndCompressImage } from '../lib/imageUtils';
import { useT } from '../lib/i18n';

interface ImageUploaderProps {
  value: string | null | undefined;
  onChange: (dataUrl: string | null) => void;
  disabled?: boolean;
  /** If true, user cannot replace or remove an existing image (seller permission rule) */
  cannotModifyExisting?: boolean;
  /** Field label. Defaults to "Product photo"; pass an empty string to hide it. */
  label?: string;
  maxDimension?: number;
  rounded?: string;
}

export function ImageUploader({
  value,
  onChange,
  disabled = false,
  cannotModifyExisting = false,
  label,
  maxDimension = 600,
  rounded = 'rounded-2xl',
}: ImageUploaderProps) {
  const t = useT();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasExistingImage = Boolean(value);
  const isReadOnly = cannotModifyExisting && hasExistingImage;
  const canEdit = !isReadOnly && !disabled;
  const fieldLabel = label ?? t('imageUploader.productImage');

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setLoading(true);
    setError(null);

    try {
      const compressedDataUrl = await readAndCompressImage(file, maxDimension);
      onChange(compressedDataUrl);
    } catch (err) {
      console.warn('Image could not be prepared:', err);
      setError(
        err instanceof ImageReadError && err.code === 'not-an-image'
          ? t('imageUploader.notAnImage')
          : t('imageUploader.unreadable')
      );
    } finally {
      setLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  function handleClear() {
    if (!canEdit) return;
    setError(null);
    onChange(null);
  }

  return (
    <div className="space-y-2">
      {fieldLabel && <span className="label">{fieldLabel}</span>}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
        disabled={!canEdit || loading}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      {error && (
        <div
          role="alert"
          className="p-2.5 rounded-xl bg-danger-soft border border-rose-200 text-rose-700 text-xs flex items-center gap-1.5 font-medium"
        >
          <AlertCircle size={14} className="shrink-0" /> {error}
        </div>
      )}

      {value ? (
        <div className="rounded-2xl overflow-hidden border border-stone-200 bg-stone-50">
          <div className="flex items-center justify-center p-2">
            <img
              src={value}
              alt={fieldLabel || t('imageUploader.preview')}
              className={`w-full h-36 object-contain ${rounded}`}
            />
          </div>

          {/* Always visible: hover-only controls cannot be reached on a phone or tablet. */}
          {canEdit && (
            <div className="grid grid-cols-2 border-t border-stone-200 divide-x divide-stone-200 bg-white">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={loading}
                className="min-h-[44px] flex items-center justify-center gap-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 transition disabled:opacity-50"
              >
                <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
                {loading ? t('imageUploader.processing') : t('imageUploader.change')}
              </button>
              <button
                type="button"
                onClick={handleClear}
                disabled={loading}
                className="min-h-[44px] flex items-center justify-center gap-1.5 text-xs font-semibold text-danger hover:bg-danger-soft transition disabled:opacity-50"
              >
                <Trash2 size={14} /> {t('imageUploader.remove')}
              </button>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={disabled || loading}
          className={`w-full h-32 border-2 border-dashed rounded-2xl p-4 flex flex-col items-center justify-center text-center transition ${
            disabled
              ? 'bg-stone-100 border-stone-200 cursor-not-allowed opacity-60'
              : 'border-stone-300 hover:border-royal-500 bg-stone-50 hover:bg-royal-50/30 text-stone-600'
          }`}
        >
          {loading ? (
            <span className="flex items-center gap-2 text-xs font-semibold text-royal-600" role="status">
              <RefreshCw size={20} className="animate-spin" /> {t('imageUploader.processing')}
            </span>
          ) : (
            <>
              <span className="w-10 h-10 rounded-xl bg-white border border-stone-200 text-royal-600 flex items-center justify-center mb-1.5 shadow-sm">
                <Upload size={20} />
              </span>
              <span className="text-xs font-bold text-ink-900">{t('imageUploader.choose')}</span>
              <span className="text-[11px] text-stone-400 mt-0.5">{t('imageUploader.formats')}</span>
            </>
          )}
        </button>
      )}

      {isReadOnly && (
        <p className="text-[11px] text-amber-700 font-medium flex items-center gap-1">
          <Lock size={12} className="shrink-0" /> {t('imageUploader.locked')}
        </p>
      )}
    </div>
  );
}
