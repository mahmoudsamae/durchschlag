import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { currentCaller } from '../../lib/auth/context';
import styles from '../account.module.css';
import { LoginForm } from './login-form';

// Step 1 of the magic link (ADR-0016). Not indexed. A signed-in user has nothing to do here.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('login');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations('login');
  const { error } = await searchParams;
  if (error !== 'link' && (await currentCaller()) !== null) redirect('/settings/company');
  return (
    <div className={[styles['page'], styles['narrow']].join(' ')}>
      <header className={styles['masthead']}>
        <p className={styles['kicker']}>{t('kicker')}</p>
        <h1 className={styles['title']}>{t('title')}</h1>
        <p className={styles['intro']}>{t('intro')}</p>
      </header>
      <LoginForm linkError={error === 'link'} devHint={process.env['EMAIL_SENDER'] === 'mailpit'} />
    </div>
  );
}
