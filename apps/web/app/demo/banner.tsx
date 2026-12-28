'use client';

import { Icon } from '@durchschlag/ui';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import { minutesLeft as until } from '../../lib/demo/limits';
import styles from './demo.module.css';
import { DemoStart } from './start';
import { useSeed } from './use-seed';

// On every page of a sandbox (ADR-0006): that the data is invented, how long it lasts, and a fresh start. While the
// example data is still being added it also asks for the next step, whichever page the visitor is on.

export function DemoBanner({
  expiresAt,
  minutesLeft,
  ready,
  incomplete,
  siteKey,
  action,
}: {
  readonly expiresAt: string;
  /** Counted by the server, so the first render is the same in the browser. */
  readonly minutesLeft: number;
  readonly ready: boolean;
  /** A service was down while the example data was made. */
  readonly incomplete: boolean;
  readonly siteKey: string;
  readonly action: string;
}) {
  const t = useTranslations('demo.banner');
  const router = useRouter();
  const pathname = usePathname();
  // These pages have the start button, or the progress, themselves.
  const ownPage = pathname.startsWith('/demo');
  useSeed(!ready && !ownPage, null);

  const [left, setLeft] = useState(minutesLeft);
  useEffect(() => {
    const timer = setInterval(() => {
      const now = until(new Date(expiresAt), new Date());
      setLeft(now);
      if (now === 0) {
        clearInterval(timer);
        router.refresh();
      }
    }, 20_000);
    return () => {
      clearInterval(timer);
    };
  }, [expiresAt, router]);

  return (
    <aside className={styles['banner']} aria-label={t('label')} data-testid="demo-banner">
      <div className={styles['bannerText']}>
        <Icon name="info" size="sm" />
        <p>
          <strong className={styles['bannerLong']}>{t('text')}</strong>
          <strong className={styles['bannerShort']} aria-hidden="true">
            {t('short')}
          </strong>{' '}
          <span>
            {left === 0
              ? t('over')
              : left > 60
                ? t('hours', { hours: Math.floor(left / 60) })
                : t('minutes', { minutes: left })}
          </span>
          {!ready ? <span> {t('preparing')}</span> : null}
          {ready && incomplete ? <span> {t('incomplete')}</span> : null}
        </p>
      </div>
      {ownPage ? null : <DemoStart siteKey={siteKey} action={action} restart />}
    </aside>
  );
}
