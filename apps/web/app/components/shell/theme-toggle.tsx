'use client';

import { DURATION_MS, EASE } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { startTransition, useId, useSyncExternalStore, type MouseEvent } from 'react';

import type { Theme } from '../../../i18n/preferences';
import { setTheme } from '../../preferences-actions';
import styles from './shell.module.css';

// One button between day and night. Without JavaScript it is a plain form posting the opposite theme. With
// JavaScript the switch happens at once in the browser (a View Transition reveals the new theme in a circle
// from the button) and the server action only stores the cookie. Reduced motion or no View Transition
// support: the theme changes instantly. The icon is pure CSS (sun ↔ moon), so it is right on first paint.

const DARK_QUERY = '(prefers-color-scheme: dark)';

function isDark(): boolean {
  const theme = document.documentElement.dataset['theme'];
  return theme === 'dark' || (theme === 'system' && window.matchMedia(DARK_QUERY).matches);
}

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(DARK_QUERY);
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  media.addEventListener('change', onChange);
  return () => {
    observer.disconnect();
    media.removeEventListener('change', onChange);
  };
}

export function ThemeToggle({ theme }: { theme: Theme }) {
  const t = useTranslations('shell');
  const maskId = useId();
  const dark = useSyncExternalStore(subscribe, isDark, () => theme === 'dark');
  const next: Theme = dark ? 'light' : 'dark';

  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const button = event.currentTarget.getBoundingClientRect();
    const x = button.left + button.width / 2;
    const y = button.top + button.height / 2;
    const apply = () => {
      document.documentElement.dataset['theme'] = next;
    };
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || typeof document.startViewTransition !== 'function') {
      apply();
    } else {
      const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      const at = `at ${String(x)}px ${String(y)}px`;
      const transition = document.startViewTransition(apply);
      void transition.ready.then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px ${at})`, `circle(${String(radius)}px ${at})`] },
          {
            duration: DURATION_MS.seal,
            easing: `cubic-bezier(${EASE.out.join(',')})`,
            pseudoElement: '::view-transition-new(root)',
          },
        );
      });
    }
    const form = new FormData();
    form.set('theme', next);
    startTransition(async () => {
      await setTheme(form);
    });
  };

  return (
    <form action={setTheme}>
      <button
        type="submit"
        name="theme"
        value={next}
        className={styles['iconButton']}
        aria-label={t('themeToggle')}
        aria-pressed={dark}
        onClick={onClick}
      >
        <svg
          viewBox="0 0 24 24"
          width="20"
          height="20"
          aria-hidden="true"
          className={styles['themeIcon']}
        >
          <mask id={maskId}>
            <rect width="24" height="24" fill="white" />
            <circle className={styles['moonCut']} cx="24" cy="2" r="6" fill="black" />
          </mask>
          <circle
            className={styles['core']}
            cx="12"
            cy="12"
            r="5"
            fill="currentColor"
            mask={`url(#${maskId})`}
          />
          <g
            className={styles['rays']}
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          >
            <path d="M12 1.5v2M12 20.5v2M1.5 12h2M20.5 12h2M4.6 4.6 6 6M18 18l1.4 1.4M4.6 19.4 6 18M18 6l1.4-1.4" />
          </g>
        </svg>
      </button>
    </form>
  );
}
