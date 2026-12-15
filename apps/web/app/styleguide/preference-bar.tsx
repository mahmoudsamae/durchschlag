import { Button, Icon } from '@durchschlag/ui';
import { cookies } from 'next/headers';
import { getLocale, getTranslations } from 'next-intl/server';

import { parseTheme, THEME_COOKIE } from '../../i18n/preferences';
import { setLocale, setTheme } from '../preferences-actions';
import styles from './styleguide.module.css';

// Plain forms posting to server actions: works without JavaScript, and the current choice is aria-pressed.

const THEME_OPTIONS = [
  ['system', 'themeSystem', 'system'],
  ['light', 'themeLight', 'sun'],
  ['dark', 'themeDark', 'moon'],
] as const;

const LOCALE_OPTIONS = [
  ['de', 'languageDe', 'de'],
  ['en', 'languageEn', 'en'],
] as const;

export async function PreferenceBar() {
  const t = await getTranslations('preferences');
  const locale = await getLocale();
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);

  return (
    <div className={styles['preferences']} role="group" aria-label={t('label')}>
      <form action={setTheme} className={styles['segmented']} aria-label={t('theme')}>
        <span className={styles['segmentedLabel']} aria-hidden="true">
          {t('theme')}
        </span>
        {THEME_OPTIONS.map(([value, key, icon]) => (
          <Button
            key={value}
            type="submit"
            name="theme"
            value={value}
            size="sm"
            variant={theme === value ? 'primary' : 'secondary'}
            aria-pressed={theme === value}
            icon={<Icon name={icon} size="sm" />}
          >
            {t(key)}
          </Button>
        ))}
      </form>
      <form action={setLocale} className={styles['segmented']} aria-label={t('language')}>
        <span className={styles['segmentedLabel']} aria-hidden="true">
          {t('language')}
        </span>
        {LOCALE_OPTIONS.map(([value, key, lang]) => (
          <Button
            key={value}
            type="submit"
            name="locale"
            value={value}
            lang={lang}
            size="sm"
            variant={locale === value ? 'primary' : 'secondary'}
            aria-pressed={locale === value}
          >
            {t(key)}
          </Button>
        ))}
      </form>
    </div>
  );
}
