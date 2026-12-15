import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';

import type de from '../messages/de.json';
import { LOCALE_COOKIE, parseLocale } from './preferences';

// No locale in the URL for the app (ADR-0010): the locale comes from a cookie, German by default.
export default getRequestConfig(async () => {
  const store = await cookies();
  const locale = parseLocale(store.get(LOCALE_COOKIE)?.value);
  const messages = (await import(`../messages/${locale}.json`)) as { default: typeof de };
  return { locale, messages: messages.default };
});
