import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, ShieldAlert, ArrowLeft } from 'lucide-react';
import { PinPad } from './PinPad';
import { CanvasField } from './ui/Surface';
import { useAuth } from '../lib/auth';
import { useT } from '../lib/i18n';
import {
  adminPinLockRemainingSeconds,
  isAdminPinSet,
  isAdminUnlocked,
  requiresAdminPin,
  verifyAdminPin,
} from '../lib/adminPin';

/**
 * The Admin PIN checkpoint.
 *
 * Wrap anything that changes the shop rather than records a sale: store
 * configuration, staff management, security settings, backup/restore, deleting
 * business data, changing admin credentials. Selling is deliberately not on that
 * list — a queue of customers is not the moment for a credential prompt.
 *
 * Two properties matter as much as the prompt itself:
 *
 *   - A device with no PIN configured is not locked out. It passes straight
 *     through with a banner inviting the admin to set one. An upgrade must never
 *     bar an existing shop from its own settings with a credential nobody has.
 *   - The unlock is held in sessionStorage for ten minutes, so an admin working
 *     through Settings is asked once, and the unlock dies with the tab and with
 *     sign-out.
 */

function useAdminPinState() {
  const [unlocked, setUnlocked] = useState(() => !requiresAdminPin());
  const [configured, setConfigured] = useState(() => isAdminPinSet());

  const refresh = useCallback(() => {
    setConfigured(isAdminPinSet());
    setUnlocked(!requiresAdminPin());
  }, []);

  // The window expires on a timer, so a tab left open re-locks on its own.
  useEffect(() => {
    const timer = setInterval(() => {
      if (isAdminPinSet() && !isAdminUnlocked()) setUnlocked(false);
    }, 15_000);
    return () => clearInterval(timer);
  }, []);

  return { unlocked, configured, refresh, setUnlocked };
}

export function AdminPinGate({
  children,
  title,
  description,
  onCancel,
}: {
  children: React.ReactNode;
  title?: string;
  description?: string;
  onCancel?: () => void;
}) {
  const t = useT();
  const { unlocked, configured, refresh } = useAdminPinState();
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const handleSubmit = useCallback(
    async (pin: string) => {
      setChecking(true);
      setError(null);
      try {
        const result = await verifyAdminPin(pin);
        if (result.ok) {
          refresh();
          return;
        }
        if (result.reason === 'locked') {
          setError(t('adminPin.lockedFor', { seconds: result.waitSeconds ?? adminPinLockRemainingSeconds() }));
        } else if (result.reason === 'wrong') {
          const left = result.remaining ?? 0;
          setError(left > 0 ? t('adminPin.attemptsLeft', { count: left }) : t('adminPin.incorrect'));
        } else if (result.reason === 'unsupported') {
          setError(t('adminPin.unsupported'));
        } else {
          setError(t('adminPin.notSetTitle'));
        }
      } finally {
        setChecking(false);
      }
    },
    [refresh, t]
  );

  // No PIN configured: pass through rather than lock an existing shop out.
  if (!configured || unlocked) return <>{children}</>;

  return (
    <CanvasField className="flex flex-col items-center justify-center px-4 py-8">
      <div className="w-full max-w-sm card p-6 animate-fade-in">
        <div className="flex flex-col items-center text-center mb-4">
          <div className="w-12 h-12 rounded-3xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center mb-3">
            <ShieldCheck size={22} strokeWidth={2.2} />
          </div>
          <h1 className="section-title text-base">{title ?? t('adminPin.title')}</h1>
          <p className="meta-label mt-1 leading-relaxed">{description ?? t('adminPin.description')}</p>
        </div>

        <PinPad
          title={t('adminPin.enter')}
          subtitle={t('adminPin.protectedAction')}
          onComplete={handleSubmit}
          onCancel={onCancel}
          loading={checking}
          error={error}
          maxLength={8}
        />
      </div>
    </CanvasField>
  );
}

/**
 * Route-level wrapper. Sends the admin back to the dashboard on cancel rather
 * than leaving them on a dead-end prompt.
 */
export function AdminPinRoute({ children, title, description }: { children: React.ReactNode; title?: string; description?: string }) {
  return (
    <AdminPinGate title={title} description={description} onCancel={() => window.history.back()}>
      {children}
    </AdminPinGate>
  );
}

/**
 * Imperative gate for a single destructive action — "delete every product",
 * "restore this backup". Renders a modal PIN pad and resolves to true only if
 * the PIN checked out (or none is configured).
 */
export function useAdminPinPrompt() {
  const t = useT();
  const [pending, setPending] = useState<{ resolve: (ok: boolean) => void; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const requestAdminPin = useCallback(
    (label?: string): Promise<boolean> => {
      if (!requiresAdminPin()) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => setPending({ resolve, label: label ?? t('adminPin.description') }));
    },
    [t]
  );

  const close = useCallback(
    (ok: boolean) => {
      setPending((current) => {
        current?.resolve(ok);
        return null;
      });
      setError(null);
    },
    []
  );

  const submit = useCallback(
    async (pin: string) => {
      setChecking(true);
      try {
        const result = await verifyAdminPin(pin);
        if (result.ok) {
          close(true);
          return;
        }
        setError(
          result.reason === 'locked'
            ? t('adminPin.lockedFor', { seconds: result.waitSeconds ?? 30 })
            : t('adminPin.incorrect')
        );
      } finally {
        setChecking(false);
      }
    },
    [close, t]
  );

  const adminPinDialog = pending ? (
    <div className="fixed inset-0 z-[80] bg-ink/50 flex items-center justify-center p-4 animate-fade-in" role="dialog" aria-modal="true">
      <div className="w-full max-w-sm max-h-[92dvh] overflow-y-auto card p-5 animate-pop-in">
        <div className="flex items-start gap-2.5 mb-3">
          <ShieldAlert size={18} className="text-amber-600 shrink-0 mt-0.5" />
          <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed">{pending.label}</p>
        </div>
        <PinPad
          title={t('adminPin.enter')}
          onComplete={submit}
          onCancel={() => close(false)}
          loading={checking}
          error={error}
          maxLength={8}
        />
      </div>
    </div>
  ) : null;

  return { requestAdminPin, adminPinDialog };
}

/** Small inline nudge for screens that pass through because no PIN is set. */
export function AdminPinNotSetBanner({ onSetPin }: { onSetPin?: () => void }) {
  const { user } = useAuth();
  const t = useT();
  if (isAdminPinSet() || user?.role !== 'admin') return null;

  return (
    <div className="p-3.5 rounded-2xl bg-amber-50/80 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/40 flex items-start gap-2.5">
      <ShieldAlert size={16} className="text-amber-600 shrink-0 mt-0.5" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-bold text-amber-900 dark:text-amber-200">{t('adminPin.notSetTitle')}</p>
        <p className="text-[11px] text-stone-600 dark:text-stone-300 mt-0.5 leading-relaxed">
          {t('adminPin.notSetDesc')}
        </p>
      </div>
      {onSetPin && (
        <button type="button" onClick={onSetPin} className="btn-secondary text-[11px] !py-1.5 !px-3 shrink-0">
          <ArrowLeft size={12} className="rotate-180" /> {t('adminPin.setPin')}
        </button>
      )}
    </div>
  );
}
