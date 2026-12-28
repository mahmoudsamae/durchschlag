import { DEMO_LIMITS } from '@durchschlag/core';
import { Button, Card } from '@durchschlag/ui';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { signOutAction } from '../account-actions';
import { PageFrame, PageHeader } from '../components/page-header';
import styles from './demo.module.css';
import { DemoStart } from './start';

// What /demo shows, as a plain component, so the styleguide can render every state without a database.

export async function DemoView({
  visitor,
  siteKey,
  action,
}: {
  /** none: nobody signed in. demo: has a sandbox. user: signed in with a real account. */
  readonly visitor: 'none' | 'demo' | 'user';
  readonly siteKey: string;
  readonly action: string;
}) {
  const t = await getTranslations('demo');
  return (
    <PageFrame width="form">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      <Card title={t(`cards.${visitor}`)}>
        {visitor === 'user' ? (
          <form action={signOutAction} className={styles['start']}>
            <p>{t('signedIn')}</p>
            <Button type="submit" variant="secondary">
              {t('signOut')}
            </Button>
          </form>
        ) : (
          <div className={styles['start']}>
            {visitor === 'demo' ? (
              <p>
                {t('running')} <Link href="/">{t('continue')}</Link>
              </p>
            ) : (
              <ul className={styles['list']}>
                {(['content', 'try', 'gone'] as const).map((key) => (
                  <li key={key}>{t(`points.${key}`, { hours: DEMO_LIMITS.ttlSeconds / 3600 })}</li>
                ))}
              </ul>
            )}
            <DemoStart siteKey={siteKey} action={action} restart={visitor === 'demo'} />
            <p className={styles['note']}>{t('privacy')}</p>
          </div>
        )}
      </Card>
    </PageFrame>
  );
}

export async function BusyView() {
  const t = await getTranslations('demo.busy');
  return (
    <PageFrame width="form">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      <Card title={t('why')}>
        <div className={styles['start']}>
          <p>{t('explain', { max: DEMO_LIMITS.maxLive })}</p>
          <Link href="/demo">{t('again')}</Link>
        </div>
      </Card>
    </PageFrame>
  );
}
