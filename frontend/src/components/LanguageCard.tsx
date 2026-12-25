import React, { useState, useRef, useEffect } from 'react';
import { Languages, Check, ChevronDown, Globe } from 'lucide-react';
import { useI18n, useT, LANGUAGES, type Language } from '../lib/i18n';

/** Small "Beta" chip beside a language whose translation is unfinished. */
function BetaChip({ label, inverted }: { label: string; inverted: boolean }) {
  return (
    <span
      className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
        inverted ? 'bg-white/20 text-current' : 'bg-amber-100 text-amber-800'
      }`}
      data-testid="language-beta"
    >
      {label}
    </span>
  );
}

export function LanguageCard() {
  const { language, setLanguage } = useI18n();
  const t = useT();

  return (
    <div className="card p-5 sm:p-6">
      <div className="flex items-center gap-2 mb-4">
        <Languages size={17} className="text-stone-400" />
        <h2 className="section-title">{t('settings.language')}</h2>
      </div>

      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {LANGUAGES.map((option) => {
            const active = option.code === language;
            return (
              <button
                key={option.code}
                onClick={() => setLanguage(option.code)}
                aria-pressed={active}
                className={`flex items-center justify-between gap-2 rounded-2xl px-4 py-3 text-xs font-semibold
                  transition active:scale-95 ${
                    active
                      ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 shadow-sm'
                      : 'inset-well !p-3 text-stone-700 dark:text-stone-300 hover:border-stone-400'
                  }`}
              >
                <span className="flex items-center gap-2">
                  {option.label}
                  {option.beta && <BetaChip label={t('language.beta')} inverted={active} />}
                </span>
                {active && <Check size={14} />}
              </button>
            );
          })}
        </div>
        {LANGUAGES.find((l) => l.code === language)?.beta && (
          <p className="text-xs text-amber-800 bg-amber-50 rounded-xl px-3 py-2">{t('language.betaHint')}</p>
        )}
        <p className="meta-label">{t('settings.languageHint')}</p>
      </div>
    </div>
  );
}

export function LanguageToggle({
  className = '',
  align = 'right',
  compact = false,
}: {
  className?: string;
  align?: 'left' | 'right';
  compact?: boolean;
}) {
  const { language, setLanguage, t } = useI18n();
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
        aria-label={t('language.change')}
        className={`flex items-center gap-1.5 ${compact ? 'px-2.5 sm:px-3' : 'px-3'} py-1.5 rounded-full bg-white dark:bg-stone-900 hover:bg-stone-50 text-stone-700 dark:text-stone-200 text-xs font-semibold border border-stone-200/80 dark:border-stone-800 shadow-xs transition active:scale-95`}
      >
        <Globe size={13} className="text-stone-500 shrink-0" />
        {compact ? (
          <>
            <span className="sm:hidden uppercase text-[11px]">{activeLang.code}</span>
            <span className="hidden sm:inline truncate max-w-[100px]">{activeLang.label}</span>
          </>
        ) : (
          <span className="truncate max-w-[100px]">{activeLang.label}</span>
        )}
        <ChevronDown
          size={12}
          className={`text-stone-400 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen && (
        <div
          className={`absolute ${align === 'left' ? 'left-0' : 'right-0'} top-full mt-2 w-52 max-w-[calc(100vw-2rem)] rounded-2xl bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-800 shadow-float-pill p-1.5 z-50 animate-pop-in`}
        >
          <div className="px-3 py-1.5 text-[10px] font-bold text-stone-400 uppercase tracking-wider">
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
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold transition ${
                    isSelected
                      ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900'
                      : 'text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    {option.label}
                    {option.beta && <BetaChip label={t('language.beta')} inverted={isSelected} />}
                  </span>
                  {isSelected && <Check size={14} />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
