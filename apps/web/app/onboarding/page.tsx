import { myTenants, sharedDb } from '@durchschlag/db';
import { Button, Card } from '@durchschlag/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { switchCompanyAction } from '../account-actions';
import { requireUser } from '../../lib/auth/context';
import styles from '../account.module.css';
import { OnboardingForm } from './onboarding-form';

// First sign-in without a company (ADR-0016). A user who already has companies but none open (they were removed from
// the one the session pointed at) can pick one here instead.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function OnboardingPage() {
  const t = await getTranslations('onboarding');
  const roles = await getTranslations('settings.roles');
  const caller = await requireUser();
  if (caller.tenantId !== null) redirect('/settings/company');
  const companies = await sharedDb().withUser(caller.userId, (tx) => myTenants(tx));

  return (
    <div className={[styles['page'], styles['narrow']].join(' ')}>
      <header className={styles['masthead']}>
        <p className={styles['kicker']}>{t('kicker')}</p>
        <h1 className={styles['title']}>{t('title')}</h1>
        <p className={styles['intro']}>{t('intro')}</p>
      </header>
      <OnboardingForm />
      {companies.length > 0 ? (
        <Card title={t('switchTitle')}>
          <ul className={styles['stack']}>
            {companies.map((company) => (
              <li key={company.tenantId}>
                <form action={switchCompanyAction} className={styles['rowForm']}>
                  <input type="hidden" name="tenantId" value={company.tenantId} />
                  <span>
                    {company.name} <span className={styles['muted']}>({roles(company.role)})</span>
                  </span>
                  <Button type="submit" variant="secondary" size="sm">
                    {t('switchButton')}
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
