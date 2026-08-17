import React, { useState, useRef, useEffect } from 'react';
import { Languages, Check, ChevronDown, Globe } from 'lucide-react';
import { useI18n, useT, LANGUAGES, type Language } from '../lib/i18n';

/**
 * Language is a per-device choice, not a store setting: one shop can easily have
 * a francophone seller on the till and an anglophone owner on the back office,
 * sharing the same account data.
 */
export function LanguageCard() {
  const { language, setLanguage } = useI18n();
  const t = useT();

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 px-4 sm:px-5 py-3.5 border-b border-black/5 dark:border-white/5">
        <Languages size={16} className="text-ink/40 dark:text-ink-400" />
        <h2 className="font-display font-bold text-sm text-ink-900 dark:text-ink-50">{t('settings.language')}</h2>
      </div>

      <div className="p-4 sm:p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {LANGUAGES.map((option) => {
            const active = option.code === language;
            return (
              <button
                key={option.code}
                onClick={() => setLanguage(option.code)}
                aria-pressed={active}
                className={`flex items-center justify-between gap-2 rounded-xl px-3.5 py-3 text-sm font-semibold
                  transition active:scale-95 ${
                    active ? 'bg-royal-600 text-white shadow-sm' : 'bg-black/5 dark:bg-white/5 text-ink/70 dark:text-ink-300 hover:bg-black/[0.07] dark:hover:bg-white/10'
                  }`}
              >
                <span>{option.label}</span>
                {active && <Check size={16} />}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-ink/40 dark:text-ink-400 mt-2.5">{t('settings.languageHint')}</p>
      </div>
    </div>
  );
}

/**
 * Sleek, responsive dropdown switcher for headers and the sign-in screen.
 * Will not overflow or collide with central branding logos.
 */
export function LanguageToggle({ className = '' }: { className?: string }) {
  const { language, setLanguage } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const activeLang = LANGUAGES.find((l) => l.code === language) || LANGUAGES[0];

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  return (
    <div ref={containerRef} className={`relative inline-block text-left ${className}`}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-label="Change language"
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15 text-ink-800 dark:text-ink-100 text-xs font-semibold backdrop-blur-sm border border-black/5 dark:border-white/10 shadow-sm transition active:scale-95"
      >
        <Globe size={13} className="text-royal-600 dark:text-royal-400 shrink-0" />
        <span className="truncate max-w-[110px]">{activeLang.label}</span>
        <ChevronDown
          size={12}
          className={`text-ink-400 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen && (
        <div className="absolute right-0 top-full mt-2 w-52 rounded-2xl bg-surface-card dark:bg-ink-900 border border-ink-200 dark:border-ink-800 shadow-2xl p-1.5 z-50 animate-scale-in">
          <div className="px-2.5 py-1 text-[10px] font-bold text-ink-400 uppercase tracking-wider">
            Language / Langue
          </div>
          <div className="space-y-0.5 mt-0.5">
            {LANGUAGES.map((option) => {
              const isSelected = option.code === language;
              return (
                <button
                  key={option.code}
                  type="button"
                  onClick={() => {
                    setLanguage(option.code);
                    setIsOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition ${
                    isSelected
                      ? 'bg-royal-50 dark:bg-royal-950/60 text-royal-600 dark:text-royal-400 font-bold'
                      : 'text-ink-700 dark:text-ink-200 hover:bg-black/5 dark:hover:bg-white/5'
                  }`}
                >
                  <span>{option.label}</span>
                  {isSelected && <Check size={14} className="text-royal-600 dark:text-royal-400" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
