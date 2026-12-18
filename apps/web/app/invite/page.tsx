import { isTokenShaped } from '@durchschlag/db';
import { Button, Card, MarginNote } from '@durchschlag/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { currentCaller } from '../../lib/auth/context';
import { parseEmail } from '../../lib/auth/service';
import styles from '../account.module.css';
import { acceptInviteAction } from './actions';

// The page an invitation link opens (ADR-0016). Like the sign-in page, opening it changes nothing: the button does.
// If somebody else is signed in in this browser, the page asks them to sign out first instead of switching silently.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('invite');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function InvitePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations('invite');
  const { token, email, error } = await searchParams;
  const address = parseEmail(email);
  const valid = isTokenShaped(token) && address !== null;
  const caller = valid ? await currentCaller() : null;
  const otherUser = caller !== null && caller.email !== address;

  return (
    <div className={[styles['page'], styles['narrow']].join(' ')}>
      <header className={styles['masthead']}>
        <h1 className={styles['title']}>{t('title')}</h1>
      </header>
      <Card>
        <div className={styles['form']}>
          {error === 'invalid' ? <MarginNote>{t('errors.invalid')}</MarginNote> : null}
          {error === 'already-member' ? <MarginNote>{t('errors.alreadyMember')}</MarginNote> : null}
          {!valid ? (
            <p>{t('incomplete')}</p>
          ) : otherUser ? (
            <MarginNote>{t('otherUser', { current: caller.email, email: address })}</MarginNote>
          ) : (
            <form action={acceptInviteAction} className={styles['form']}>
              <p>{t('intro', { email: address })}</p>
              <input type="hidden" name="token" value={token} />
              <input type="hidden" name="email" value={address} />
              <div className={styles['actions']}>
                <Button type="submit">{t('button')}</Button>
              </div>
              <p className={styles['muted']}>{t('why')}</p>
            </form>
          )}
        </div>
      </Card>
    </div>
  );
}
