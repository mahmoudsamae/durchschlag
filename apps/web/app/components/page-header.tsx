import type { ReactNode } from 'react';

import { cx } from './cx';
import styles from './page-header.module.css';

// One frame and one header for every page of the app (ADR-0011), so widths, spacing and the kicker / title /
// intro rhythm are the same on the list, the dashboard, the settings and the sign-in pages.

const WIDTHS = {
  /** Sign-in, onboarding, invitation: one short form. */
  narrow: 'narrow',
  /** Settings forms and the team page. */
  form: 'form',
  /** List and dashboard. */
  wide: 'wide',
} as const;

export function PageFrame({
  width = 'form',
  children,
}: {
  width?: keyof typeof WIDTHS;
  children: ReactNode;
}) {
  return (
    <div className={cx(styles['page'], styles[WIDTHS[width]])} data-width={width}>
      {children}
    </div>
  );
}

export function PageHeader({
  kicker,
  title,
  intro,
  actions,
}: {
  kicker: ReactNode;
  title: ReactNode;
  intro?: ReactNode;
  /** Buttons at the end of the title row; at most one of them is primary. */
  actions?: ReactNode;
}) {
  return (
    <header className={styles['masthead']}>
      <p className={styles['kicker']}>{kicker}</p>
      <div className={styles['titleRow']}>
        <h1 className={styles['title']}>{title}</h1>
        {actions ? <div className={styles['actions']}>{actions}</div> : null}
      </div>
      {intro ? <p className={styles['intro']}>{intro}</p> : null}
    </header>
  );
}
