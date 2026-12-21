import React, { useEffect, useState } from 'react';
import { Sparkles, X, Maximize2 } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useT } from '../lib/i18n';
import { useAuth } from '../lib/auth';
import { AgentChatPanel } from './AgentChatPanel';

/**
 * Floating omnipresent AI Agent drawer mounted across all admin/manager views.
 * Toggle with the bottom-right pill or Ctrl+K / Cmd+K from anywhere.
 */
export function GlobalAgentWidget() {
  const { user } = useAuth();
  const t = useT();
  const location = useLocation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // Hide the floating pill when already viewing the full-screen AI Agent Studio
  if (!user || user.role === 'seller' || location.pathname.startsWith('/admin/copilot')) {
    return null;
  }

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={t('agent.fabLabel')}
          className="fixed right-4 bottom-24 md:bottom-6 z-40 inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-lg hover:bg-black dark:hover:bg-white transition active:scale-95 text-xs font-bold"
        >
          <Sparkles size={15} />
          <span>{t('agent.fabLabel')}</span>
        </button>
      )}

      {open && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label={t('agent.title')}
        >
          <div
            className="fixed inset-0 bg-black/30 backdrop-blur-sm animate-fade-in"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-full max-w-md h-dvh bg-white dark:bg-stone-900 border-l border-stone-200 dark:border-stone-800 shadow-2xl flex flex-col z-10 pt-safe pb-safe">
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-stone-200/70 dark:border-stone-800 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-center shrink-0">
                  <Sparkles size={15} />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-ink-900 dark:text-ink-50 truncate">{t('agent.title')}</div>
                  <div className="text-[10px] text-stone-400 truncate">Ctrl+K</div>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    navigate('/admin/copilot');
                  }}
                  title={t('agent.title')}
                  className="w-8 h-8 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 flex items-center justify-center hover:bg-stone-200 dark:hover:bg-stone-700 transition"
                >
                  <Maximize2 size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label={t('agent.close')}
                  className="w-8 h-8 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 flex items-center justify-center hover:bg-stone-200 dark:hover:bg-stone-700 transition"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0">
              <AgentChatPanel compact onNavigate={() => setOpen(false)} />
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
