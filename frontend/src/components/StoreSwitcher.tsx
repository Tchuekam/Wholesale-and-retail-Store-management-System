import React, { useEffect, useRef, useState } from 'react';
import { Store, ChevronDown, Check, Plus, Loader2 } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useT } from '../lib/i18n';
import { useToast } from './ui/Toast';
import { roleLabelKey } from '../lib/people';
import { GoogleCreateStoreModal } from './GoogleCreateStoreModal';

export function StoreSwitcher({ onSwitched }: { onSwitched?: () => void }) {
  const { user, store, stores, offlineSession, switchStore, createStore } = useAuth();
  const t = useT();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [switchingId, setSwitchingId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function onOutside(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [open]);

  if (!user || user.is_guest || user.role === 'seller' || offlineSession) {
    return null;
  }

  async function handleSelect(storeId: number, storeName: string) {
    if (storeId === store?.id) {
      setOpen(false);
      return;
    }
    setSwitchingId(storeId);
    try {
      await switchStore(storeId);
      toast.success(t('stores.switchedToast', { name: storeName }));
      setOpen(false);
      onSwitched?.();
    } catch (err: any) {
      if (typeof err?.message === 'string' && err.message.startsWith('PENDING_SYNC:')) {
        const count = err.message.split(':')[1] || '1';
        toast.error(t('stores.pendingSyncBlocked', { count }));
      } else {
        toast.error(err?.message || t('stores.switchFailed'));
      }
    } finally {
      setSwitchingId(null);
    }
  }

  const label =
    stores.length > 1
      ? t('stores.countLabel', { count: stores.length })
      : t('stores.singleLabel');

  return (
    <div ref={wrapRef} className="relative px-3 pb-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-stone-100/80 dark:bg-stone-800/70 hover:bg-stone-200/70 dark:hover:bg-stone-800 border border-stone-200/60 dark:border-stone-700/60 text-left transition"
        aria-expanded={open}
        aria-label={t('stores.switchStore')}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Store size={14} className="text-stone-500 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">
              {store?.name || 'MAGIDA'}
            </div>
            <div className="text-[10px] text-stone-500 truncate">{label}</div>
          </div>
        </div>
        <ChevronDown
          size={14}
          className={`text-stone-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div className="absolute left-3 right-3 top-full mt-1 z-40 card p-1.5 shadow-lg border border-stone-200/80 dark:border-stone-700/80 space-y-1 animate-pop-in">
          <div className="max-h-56 overflow-y-auto space-y-0.5">
            {stores.map((item) => {
              const current = item.is_current || item.id === store?.id;
              const suspended = item.status === 'suspended';
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={switchingId !== null || suspended}
                  onClick={() => handleSelect(item.id, item.name)}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-xs transition ${
                    current
                      ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 font-semibold'
                      : suspended
                        ? 'opacity-50 cursor-not-allowed text-stone-500'
                        : 'hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-700 dark:text-stone-200'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{item.name}</div>
                    <div className={`text-[10px] truncate ${current ? 'opacity-75' : 'text-stone-400'}`}>
                      {t(roleLabelKey(item.role))} · {item.currency}
                      {suspended ? ` · ${t('stores.suspendedBadge')}` : ''}
                    </div>
                  </div>
                  {switchingId === item.id ? (
                    <Loader2 size={13} className="animate-spin shrink-0" />
                  ) : current ? (
                    <Check size={13} className="shrink-0" />
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="pt-1 border-t border-stone-200/60 dark:border-stone-800">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setCreateOpen(true);
              }}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-semibold text-stone-700 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800 transition"
            >
              <Plus size={13} className="shrink-0" />
              <span>{t('stores.newStore')}</span>
            </button>
          </div>
        </div>
      )}

      <GoogleCreateStoreModal
        open={createOpen}
        mode="new_store"
        onClose={() => setCreateOpen(false)}
        onSubmit={async (data) => {
          await createStore({
            name: data.store_name,
            currency: data.currency,
            phone: data.phone,
            address: data.address,
          });
          setCreateOpen(false);
        }}
      />
    </div>
  );
}
