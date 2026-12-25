import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { en } from './locales/en';
import { setLocale } from './format';

export type Language = 'en' | 'fr' | 'pcm' | 'nuf' | 'fub';
export type TranslationKey = keyof typeof en;
export type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;
type Dictionary = Record<string, string>;

/**
 * English ships in the main bundle because it is the fallback for every
 * missing key. The other languages are loaded on demand: together they were
 * more than half of the code every device parsed at startup, and a device uses
 * one. The service worker precaches every chunk, and the Android app bundles
 * them, so a language that is not loaded yet is still available offline.
 */
const LOADERS: Record<Exclude<Language, 'en'>, () => Promise<Dictionary>> = {
  fr: () => import('./locales/fr').then((m) => m.fr),
  pcm: () => import('./locales/pcm').then((m) => m.pcm),
  nuf: () => import('./locales/nuf').then((m) => m.nuf),
  fub: () => import('./locales/fub').then((m) => m.fub),
};
const loadedDictionaries: Partial<Record<Language, Dictionary>> = { en };

function loadDictionary(language: Language): Promise<Dictionary> {
  const cached = loadedDictionaries[language];
  if (cached) return Promise.resolve(cached);
  return LOADERS[language as Exclude<Language, 'en'>]().then((dictionary) => {
    loadedDictionaries[language] = dictionary;
    return dictionary;
  });
}

/**
 * Load the device's language before the first render, so a French till never
 * flashes English while its dictionary arrives. Never rejects: if the chunk
 * cannot be loaded the app starts in English rather than not at all.
 */
export function preloadInitialLanguage(): Promise<void> {
  return loadDictionary(detectLanguage()).then(
    () => undefined,
    () => undefined
  );
}

/**
 * `beta` marks a language whose translation is unfinished: missing strings
 * show in English (or French, for some Fe'efe'e screens), and the pickers say
 * so. test-i18n-regressions.mjs fails if this flag and the real coverage
 * disagree, so finishing a translation means removing the flag, and nobody can
 * quietly ship a half-translated language as complete.
 */
export const LANGUAGES: { code: Language; label: string; beta?: boolean }[] = [
  { code: 'en', label: 'English' },
  { code: 'fr', label: 'Français' },
  { code: 'pcm', label: 'Pidjin (Kamtok)', beta: true },
  { code: 'nuf', label: 'Bamiléké (Fe\'efe\'e)', beta: true },
  { code: 'fub', label: 'Fulfulbe', beta: true },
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
  t: Translate;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  // The language and its dictionary change together, so the UI never shows
  // one language's strings under another's date and number formats.
  const [state, setState] = useState<{ language: Language; dictionary: Dictionary }>(() => {
    const detected = detectLanguage();
    const dictionary = loadedDictionaries[detected];
    return dictionary ? { language: detected, dictionary } : { language: 'en', dictionary: en };
  });
  const { language, dictionary } = state;

  useEffect(() => {
    document.documentElement.lang = language;
    setLocale(localeTag(language));
  }, [language]);

  // If the stored language was not preloaded (preloadInitialLanguage failed or
  // was skipped), start in English and switch once its dictionary arrives.
  useEffect(() => {
    const detected = detectLanguage();
    if (detected === state.language) return;
    let cancelled = false;
    loadDictionary(detected)
      .then((loaded) => {
        if (!cancelled) setState({ language: detected, dictionary: loaded });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // Runs once at mount: later changes go through setLanguage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setLanguage = useCallback((lang: Language) => {
    loadDictionary(lang)
      .then((loaded) => {
        localStorage.setItem(STORAGE_KEY, lang);
        setState({ language: lang, dictionary: loaded });
      })
      // Offline in a browser that never cached this language: keep the
      // current one rather than switching to a half-translated screen.
      .catch((err) => console.warn(`Language ${lang} could not be loaded`, err));
  }, []);

  const t = useCallback<I18nValue['t']>(
    (key, vars) => interpolate(dictionary[key] ?? en[key] ?? String(key), vars),
    [dictionary]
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

/**
 * Translate without the provider, for the few screens that render above it
 * (the crash screen) and for messages built outside React (the API client). Uses the device's language if its dictionary is already
 * loaded — it is preloaded before the first render — and English otherwise.
 */
export function translateOutsideProvider(key: TranslationKey, vars?: Record<string, string | number>): string {
  const dictionary = loadedDictionaries[detectLanguage()] ?? en;
  return interpolate(dictionary[key] ?? en[key] ?? String(key), vars);
}

function interpolate(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  let result = text;
  for (const [name, value] of Object.entries(vars)) {
    result = result.replace(new RegExp(`\\{${name}\\}`, 'g'), String(value));
  }
  return result;
}

/** The locale tag used for dates and numbers. */
export function localeTag(language: Language): string {
  return language === 'en' ? 'en-GB' : 'fr-CM';
}
