import React, { useEffect, useState } from 'react';
import { Delete, ArrowRight, Loader2, Lock } from 'lucide-react';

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
  title = 'Enter PIN',
  subtitle,
  maxLength = 6,
  loading = false,
  error = null,
}: PinPadProps) {
  const [pin, setPin] = useState('');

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
    <div className="w-full max-w-xs mx-auto flex flex-col items-center select-none animate-scale-in">
      <div className="w-12 h-12 rounded-2xl bg-royal-100 dark:bg-royal-950/60 text-royal-600 dark:text-royal-400 flex items-center justify-center mb-3">
        <Lock size={22} strokeWidth={2.2} />
      </div>

      <h2 className="text-xl font-bold text-ink-900 dark:text-ink-50 text-center">{title}</h2>
      {subtitle && <p className="text-xs text-ink-500 text-center mt-1 mb-4">{subtitle}</p>}

      {/* PIN Dots display */}
      <div className="flex items-center gap-3 my-4">
        {Array.from({ length: 4 }).map((_, idx) => {
          const filled = idx < pin.length;
          return (
            <div
              key={idx}
              className={`w-4 h-4 rounded-full transition-all duration-200 ${
                filled
                  ? 'bg-royal-600 scale-110 shadow-sm'
                  : 'border-2 border-ink-300 dark:border-ink-700 bg-transparent'
              }`}
            />
          );
        })}
      </div>

      {error && (
        <p className="text-xs text-center font-medium text-danger bg-danger/10 px-3 py-1.5 rounded-lg mb-3 animate-shake">
          {error}
        </p>
      )}

      {/* Numeric Keypad */}
      <div className="grid grid-cols-3 gap-3 w-full mt-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button
            key={d}
            type="button"
            disabled={loading}
            onClick={() => handleDigit(d)}
            className="h-14 rounded-2xl bg-surface-card dark:bg-ink-900/80 border border-ink-200/80 dark:border-ink-800
                       font-display font-semibold text-2xl text-ink-900 dark:text-ink-100 shadow-sm
                       active:scale-95 active:bg-royal-50 dark:active:bg-royal-950/50 hover:border-royal-300 transition-all"
          >
            {d}
          </button>
        ))}

        <button
          type="button"
          disabled={loading || pin.length === 0}
          onClick={handleClear}
          className="h-14 rounded-2xl text-xs font-semibold text-ink-400 hover:text-ink-600 active:scale-95 transition-all flex items-center justify-center"
        >
          CLEAR
        </button>

        <button
          type="button"
          disabled={loading}
          onClick={() => handleDigit('0')}
          className="h-14 rounded-2xl bg-surface-card dark:bg-ink-900/80 border border-ink-200/80 dark:border-ink-800
                     font-display font-semibold text-2xl text-ink-900 dark:text-ink-100 shadow-sm
                     active:scale-95 active:bg-royal-50 dark:active:bg-royal-950/50 hover:border-royal-300 transition-all"
        >
          0
        </button>

        <button
          type="button"
          disabled={loading}
          onClick={handleDelete}
          className="h-14 rounded-2xl bg-surface-card dark:bg-ink-900/80 border border-ink-200/80 dark:border-ink-800
                     text-ink-600 dark:text-ink-300 shadow-sm active:scale-95 hover:border-royal-300 transition-all flex items-center justify-center"
        >
          <Delete size={22} />
        </button>
      </div>

      <div className="flex gap-2 w-full mt-4">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="btn-secondary flex-1 py-3 text-sm rounded-xl font-medium"
          >
            Back
          </button>
        )}
        {pin.length >= 4 && (
          <button
            type="button"
            onClick={handleSubmit}
            disabled={loading}
            className="btn-primary flex-1 py-3 text-sm rounded-xl font-medium flex items-center justify-center gap-1.5"
          >
            {loading ? <Loader2 size={16} className="animate-spin" /> : <ArrowRight size={16} />}
            Enter
          </button>
        )}
      </div>
    </div>
  );
}
