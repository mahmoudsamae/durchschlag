import { isTokenShaped } from '@durchschlag/db';
import { Button, Card } from '@durchschlag/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { parseEmail } from '../../../lib/auth/service';
import styles from '../../account.module.css';
import { confirmLoginAction } from '../actions';

// The page a login link opens (ADR-0016). Opening it signs nobody in: mail scanners and link previews open links on
// their own, so only the POST of this button does. The token stays in the URL and in a hidden field; the page is
// never cached and sends no Referer (next.config.ts).

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('login.confirm');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function ConfirmPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations('login.confirm');
  const { token, email } = await searchParams;
  const address = parseEmail(email);
  const valid = isTokenShaped(token) && address !== null;

  return (
    <div className={[styles['page'], styles['narrow']].join(' ')}>
      <header className={styles['masthead']}>
        <h1 className={styles['title']}>{t('title')}</h1>
      </header>
      <Card>
        {valid ? (
          <form action={confirmLoginAction} className={styles['form']}>
            <p>{t('intro', { email: address })}</p>
            <input type="hidden" name="token" value={token} />
            <input type="hidden" name="email" value={address} />
            <div className={styles['actions']}>
              <Button type="submit">{t('button')}</Button>
            </div>
            <p className={styles['muted']}>{t('why')}</p>
          </form>
        ) : (
          <div className={styles['stack']}>
            <p>{t('incomplete')}</p>
            <Link href="/login">{t('newLink')}</Link>
          </div>
        )}
      </Card>
    </div>
  );
}
