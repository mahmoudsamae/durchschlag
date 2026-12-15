'use client';

import { Icon } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';

import type { Locale, Theme } from '../../../i18n/preferences';
import { setLocale, setTheme } from '../../preferences-actions';
import styles from './shell.module.css';

// Segmented controls as plain forms posting to server actions: they work without JavaScript, and the
// current choice is aria-pressed. The language switch sits in the top bar; the three-way theme choice
// (including "like the system") lives in the mobile menu and the command palette.

export function LocaleSwitch({
  locale,
  tone = 'ground',
}: {
  locale: Locale;
  tone?: 'ground' | 'brand';
}) {
  const t = useTranslations('preferences');
  return (
    <form
      action={setLocale}
      className={styles['segmented']}
      data-tone={tone}
      aria-label={t('language')}
    >
      {(
        [
          ['de', 'DE', 'languageDe'],
          ['en', 'EN', 'languageEn'],
        ] as const
      ).map(([value, short, name]) => (
        <button
          key={value}
          type="submit"
          name="locale"
          value={value}
          lang={value}
          aria-pressed={locale === value}
          className={styles['segment']}
        >
          {short}
          <span className="visually-hidden"> ({t(name)})</span>
        </button>
      ))}
    </form>
  );
}

export function ThemeChoice({ theme }: { theme: Theme }) {
  const t = useTranslations('preferences');
  return (
    <form
      action={setTheme}
      className={styles['segmented']}
      data-tone="brand"
      aria-label={t('theme')}
    >
      {(
        [
          ['system', 'themeSystem', 'system'],
          ['light', 'themeLight', 'sun'],
          ['dark', 'themeDark', 'moon'],
        ] as const
      ).map(([value, key, icon]) => (
        <button
          key={value}
          type="submit"
          name="theme"
          value={value}
          aria-pressed={theme === value}
          className={styles['segment']}
        >
          <Icon name={icon} size="sm" />
          {t(key)}
        </button>
      ))}
    </form>
  );
}
