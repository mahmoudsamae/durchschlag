'use server';

import { cookies } from 'next/headers';

import {
  LOCALE_COOKIE,
  parseLocale,
  parseTheme,
  PREFERENCE_MAX_AGE,
  THEME_COOKIE,
} from '../i18n/preferences';

// Display preferences only. Unknown values fall back to the defaults, so a forged form post can only pick
// one of the known options. Setting a cookie in a server action re-renders the current page.

/** A form field as a string; files and missing fields become "" (and then the default). */
const field = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
};

const cookieOptions = {
  path: '/',
  maxAge: PREFERENCE_MAX_AGE,
  sameSite: 'lax',
  httpOnly: true,
} as const;

export async function setTheme(formData: FormData): Promise<void> {
  const store = await cookies();
  store.set(THEME_COOKIE, parseTheme(field(formData, 'theme')), cookieOptions);
}

export async function setLocale(formData: FormData): Promise<void> {
  const store = await cookies();
  store.set(LOCALE_COOKIE, parseLocale(field(formData, 'locale')), cookieOptions);
}
