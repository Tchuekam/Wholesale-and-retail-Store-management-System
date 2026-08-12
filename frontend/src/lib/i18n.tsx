import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { en } from './locales/en';
import { fr } from './locales/fr';
import { pcm } from './locales/pcm';
import { nuf } from './locales/nuf';
import { fub } from './locales/fub';
import { setLocale } from './format';

export type Language = 'en' | 'fr' | 'pcm' | 'nuf' | 'fub';
export type TranslationKey = keyof typeof en;

const DICTIONARIES: Record<Language, Record<string, string>> = { en, fr, pcm, nuf, fub };

export const LANGUAGES: { code: Language; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'fr', label: 'Français' },
  { code: 'pcm', label: 'Pidjin (Kamtok)' },
  { code: 'nuf', label: 'Bamiléké (Fe\'efe\'e)' },
  { code: 'fub', label: 'Fulfulbe' },
];

const STORAGE_KEY = 'app_language';

/**
 * Cameroon is francophone-majority, so the browser's own locale is the best
 * first guess — an English-only till would be a real barrier on the shop floor.
 */
function detectLanguage(): Language {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === 'en' || stored === 'fr' || stored === 'pcm' || stored === 'nuf' || stored === 'fub') {
    return stored as Language;
  }
  const preferred = navigator.languages?.[0] ?? navigator.language ?? 'en';
  return preferred.toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

interface I18nValue {
  language: Language;
  setLanguage: (lang: Language) => void;
  /**
   * Translate a key, optionally interpolating `{name}` placeholders.
   * Falls back to English, then to the key itself, so a missing string is
   * visible in development but never crashes a till mid-sale.
   */
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => detectLanguage());

  useEffect(() => {
    document.documentElement.lang = language;
    setLocale(localeTag(language));
  }, [language]);

  const setLanguage = useCallback((lang: Language) => {
    localStorage.setItem(STORAGE_KEY, lang);
    setLanguageState(lang);
  }, []);

  const t = useCallback<I18nValue['t']>(
    (key, vars) => {
      const dictionary = DICTIONARIES[language] || en;
      let text = dictionary[key] ?? en[key] ?? String(key);
      if (vars) {
        for (const [name, value] of Object.entries(vars)) {
          text = text.replace(new RegExp(`\\{${name}\\}`, 'g'), String(value));
        }
      }
      return text;
    },
    [language]
  );

  const value = useMemo(() => ({ language, setLanguage, t }), [language, setLanguage, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}

/** Shorthand for the common case where only the translate function is needed. */
export function useT() {
  return useI18n().t;
}

/** The locale tag used for dates and numbers. */
export function localeTag(language: Language): string {
  return language === 'en' ? 'en-GB' : 'fr-CM';
}
