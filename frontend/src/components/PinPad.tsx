import React, { useEffect, useState } from 'react';
import { Delete, ArrowRight, Loader2, Lock } from 'lucide-react';
import { useT } from '../lib/i18n';

interface PinPadProps {
  onComplete: (pin: string) => void | Promise<void>;
  onCancel?: () => void;
  title?: string;
  subtitle?: string;
  maxLength?: number;
  loading?: boolean;
  error?: string | null;
}

export function PinPad({
  onComplete,
  onCancel,
  title,
  subtitle,
  maxLength = 6,
  loading = false,
  error = null,
}: PinPadProps) {
  const t = useT();
  const [pin, setPin] = useState('');

  /**
   * Start clean after a rejected attempt.
   *
   * Without this the digits of the failed attempt stay in the buffer and the
   * next ones are appended to them, so the second try submits both attempts
   * concatenated, the third is refused outright for exceeding maxLength, and the
   * error message freezes on the count from the first failure. On a PIN pad that
   * locks out after a few tries, that is the difference between "I mistyped" and
   * "this thing is broken".
   */
  useEffect(() => {
    if (error) setPin('');
  }, [error]);

  const handleDigit = (digit: string) => {
    if (loading) return;
    if (pin.length < maxLength) {
      const next = pin + digit;
      setPin(next);
      if (next.length >= 4 && next.length === maxLength) {
        onComplete(next);
      }
    }
  };

  const handleDelete = () => {
    if (loading) return;
    setPin((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    if (loading) return;
    setPin('');
  };

  const handleSubmit = () => {
    if (loading || pin.length < 4) return;
    onComplete(pin);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (loading) return;
      if (/^[0-9]$/.test(e.key)) {
        handleDigit(e.key);
      } else if (e.key === 'Backspace') {
        handleDelete();
      } else if (e.key === 'Enter') {
        handleSubmit();
      } else if (e.key === 'Escape' && onCancel) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pin, loading]);

  return (
    <div className="w-full max-w-xs mx-auto flex flex-col items-center select-none animate-pop-in">
      <div className="w-12 h-12 rounded-2xl bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 flex items-center justify-center mb-3 shadow-xs">
        <Lock size={20} strokeWidth={2.2} />
      </div>

      <h2 className="section-title text-lg text-center">{title ?? t('pinPad.title')}</h2>
      {subtitle && <p className="meta-label text-center mt-0.5 mb-3">{subtitle}</p>}

      {/* PIN Dots display — one per allowed digit, so the pad shows how long a
          PIN it will accept instead of always claiming four. */}
      <div className="flex items-center gap-2 my-3">
        {Array.from({ length: maxLength }).map((_, idx) => {
          const filled = idx < pin.length;
          return (
            <div
              key={idx}
              className={`w-3.5 h-3.5 rounded-full transition-all duration-200 ${
                filled
                  ? 'bg-stone-900 dark:bg-stone-100 scale-110 shadow-xs'
                  : 'border-2 border-stone-300 dark:border-stone-700 bg-transparent'
              }`}
            />
          );
        })}
      </div>

      {error && (
        <p className="text-xs text-center font-semibold text-rose-600 bg-rose-50 dark:bg-rose-950/50 border border-rose-200/60 dark:border-rose-800 px-3 py-1.5 rounded-full mb-3">
          {error}
        </p>
      )}

      {/* Numeric Keypad */}
      <div className="grid grid-cols-3 gap-2.5 w-full mt-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button
            key={d}
            type="button"
            disabled={loading}
            onClick={() => handleDigit(d)}
            className="h-14 rounded-2xl inset-well !p-0
                       font-display font-bold text-xl text-ink-900 dark:text-ink-50 shadow-xs
                       active:scale-95 active:bg-stone-200 dark:active:bg-stone-800 hover:border-stone-400 transition-all flex items-center justify-center"
          >
            {d}
          </button>
        ))}

        <button
          type="button"
          disabled={loading || pin.length === 0}
          onClick={handleClear}
          className="h-14 rounded-2xl text-xs font-semibold text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 active:scale-95 transition-all flex items-center justify-center"
        >
          {t('pinPad.clear')}
        </button>

        <button
          type="button"
          disabled={loading}
          onClick={() => handleDigit('0')}
          className="h-14 rounded-2xl inset-well !p-0
                     font-display font-bold text-xl text-ink-900 dark:text-ink-50 shadow-xs
                     active:scale-95 active:bg-stone-200 dark:active:bg-stone-800 hover:border-stone-400 transition-all flex items-center justify-center"
        >
          0
        </button>

        <button
          type="button"
          disabled={loading}
          onClick={handleDelete}
          aria-label={t('pinPad.deleteDigit')}
          className="h-14 rounded-2xl inset-well !p-0
                     text-stone-600 dark:text-stone-400 shadow-xs active:scale-95 hover:border-stone-400 transition-all flex items-center justify-center"
        >
          <Delete size={20} />
        </button>
      </div>

      <div className="flex gap-2 w-full mt-4">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="btn-secondary flex-1"
          >
            {t('common.back')}
          </button>
        )}
        {pin.length >= 4 && (
          <button
            type="button"
            onClick={handleSubmit}
            disabled={loading}
            className="pill-action flex-1"
          >
            {loading ? <Loader2 size={15} className="animate-spin" /> : <ArrowRight size={15} />}
            <span>{t('pinPad.submit')}</span>
          </button>
        )}
      </div>
    </div>
  );
}
