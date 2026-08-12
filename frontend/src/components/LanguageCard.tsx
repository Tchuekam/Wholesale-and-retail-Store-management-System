import React from 'react';
import { Languages, Check } from 'lucide-react';
import { useI18n, useT, LANGUAGES } from '../lib/i18n';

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
      <div className="flex items-center gap-2 px-4 sm:px-5 py-3.5 border-b border-black/5">
        <Languages size={16} className="text-ink/40" />
        <h2 className="font-display font-bold text-sm">{t('settings.language')}</h2>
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
                    active ? 'bg-royal-600 text-white' : 'bg-black/5 text-ink/60 hover:bg-black/[0.07]'
                  }`}
              >
                {option.label}
                {active && <Check size={15} />}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-ink/40 mt-2.5">{t('settings.languageHint')}</p>
      </div>
    </div>
  );
}

/** Compact switcher for the sign-in screen, where there is no Settings page yet. */
export function LanguageToggle() {
  const { language, setLanguage } = useI18n();

  return (
    <div className="flex flex-wrap items-center justify-center gap-1 rounded-2xl bg-black/5 p-1 max-w-full" role="group" aria-label="Language">
      {LANGUAGES.map((option) => {
        const active = option.code === language;
        return (
          <button
            key={option.code}
            onClick={() => setLanguage(option.code)}
            aria-pressed={active}
            className={`px-2.5 py-1 rounded-xl text-xs font-semibold transition ${
              active ? 'bg-white text-ink shadow-sm' : 'text-ink/60 hover:text-ink'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
