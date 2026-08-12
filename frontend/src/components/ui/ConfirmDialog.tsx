import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';

interface ConfirmOptions {
  title: string;
  /** Supporting detail. Say what will actually happen, not "are you sure?". */
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button, for anything destructive. */
  destructive?: boolean;
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

interface PendingConfirm extends ConfirmOptions {
  resolve: (value: boolean) => void;
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  const confirm = useCallback<Confirm>(
    (options) => new Promise<boolean>((resolve) => setPending({ ...options, resolve })),
    []
  );

  const close = useCallback(
    (result: boolean) => {
      setPending((current) => {
        current?.resolve(result);
        return null;
      });
    },
    []
  );

  // Escape to cancel, Enter to confirm — a till is often driven by a keyboard.
  useEffect(() => {
    if (!pending) return;
    confirmRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
      if (e.key === 'Enter') close(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending, close]);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <div
          className="fixed inset-0 z-[70] bg-ink/50 flex items-end sm:items-center justify-center sm:p-4 animate-fade-in print-hide"
          onClick={() => close(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl p-5 pb-safe sm:pb-5 animate-sheet-in"
            onClick={(e) => e.stopPropagation()}
          >
            {pending.destructive && (
              <div className="w-11 h-11 rounded-full bg-danger/10 text-danger flex items-center justify-center mb-3">
                <AlertTriangle size={20} />
              </div>
            )}
            <h2 className="font-display font-bold text-lg leading-snug">{pending.title}</h2>
            {pending.message && <p className="text-sm text-ink/60 mt-1.5 leading-relaxed">{pending.message}</p>}

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 mt-5">
              <button onClick={() => close(false)} className="btn-ghost sm:min-w-[100px]">
                {pending.cancelLabel ?? 'Cancel'}
              </button>
              <button
                ref={confirmRef}
                onClick={() => close(true)}
                className={`${pending.destructive ? 'btn-danger' : 'btn-primary'} sm:min-w-[100px]`}
              >
                {pending.confirmLabel ?? 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): Confirm {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm must be used within ConfirmProvider');
  return ctx;
}

/** Full-screen blocking spinner, for the gap between a tap and a modal opening. */
export function BlockingSpinner() {
  return (
    <div className="fixed inset-0 z-[65] bg-ink/40 flex items-center justify-center animate-fade-in print-hide">
      <Loader2 size={28} className="animate-spin text-white" />
    </div>
  );
}
