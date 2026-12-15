// Per-visitor display preferences, kept in two cookies. Pure helpers: no Next.js imports, so they are unit tested.

export const LOCALES = ['de', 'en'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'de';

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = 'system';

export const LOCALE_COOKIE = 'locale';
export const THEME_COOKIE = 'theme';
/** One year. The cookies hold no personal data, only a display choice. */
export const PREFERENCE_MAX_AGE = 60 * 60 * 24 * 365;

/** Any cookie value that is not a known locale falls back to German. */
export function parseLocale(value: string | undefined | null): Locale {
  return LOCALES.find((l) => l === value) ?? DEFAULT_LOCALE;
}

/** Any cookie value that is not a known theme falls back to the system setting. */
export function parseTheme(value: string | undefined | null): Theme {
  return THEMES.find((t) => t === value) ?? DEFAULT_THEME;
}
