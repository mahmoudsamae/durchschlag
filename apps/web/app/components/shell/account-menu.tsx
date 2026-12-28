import { getTranslations } from 'next-intl/server';

import { signOutAction, signOutEverywhereAction, switchCompanyAction } from '../../account-actions';
import type { AccountView } from '../../../lib/auth/shell';
import styles from './shell.module.css';

// Who is signed in, which company is open, how to switch and how to sign out. Plain forms with server actions: no
// client code, so it also works while the page is still loading. Only rendered for a signed-in user.

export async function AccountMenu({ account }: { account: AccountView }) {
  const t = await getTranslations('account');
  const others = account.companies.filter((c) => c.tenantId !== account.tenantId);
  const current = account.companies.find((c) => c.tenantId === account.tenantId);
  return (
    <section className={styles['account']} aria-label={t('menu')}>
      <div>
        <p className={styles['accountLabel']}>{t('signedInAs')}</p>
        <p className={styles['accountEmail']} data-testid="account-email">
          {account.demo ? t('demoVisitor') : account.email}
        </p>
      </div>
      {account.companies.length > 0 ? (
        <div>
          <p className={styles['accountLabel']}>{t('company')}</p>
          <ul className={styles['accountList']}>
            {current ? (
              <li className={styles['accountCurrent']} aria-current="true">
                {current.name}
              </li>
            ) : null}
            {others.map((company) => (
              <li key={company.tenantId}>
                <form action={switchCompanyAction}>
                  <input type="hidden" name="tenantId" value={company.tenantId} />
                  <button type="submit" className={styles['accountButton']}>
                    {t('switch')}: {company.name}
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ul className={styles['accountList']}>
        <li>
          <form action={signOutAction}>
            <button type="submit" className={styles['accountButton']}>
              {account.demo ? t('endDemo') : t('signOut')}
            </button>
          </form>
        </li>
        {account.demo ? null : (
          <li>
            <form action={signOutEverywhereAction}>
              <button type="submit" className={styles['accountButton']}>
                {t('signOutEverywhere')}
              </button>
            </form>
          </li>
        )}
      </ul>
    </section>
  );
}
