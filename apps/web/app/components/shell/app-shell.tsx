import { can } from '@durchschlag/core';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

import { parseLocale, parseTheme, THEME_COOKIE } from '../../../i18n/preferences';
import { uploadsEnabled } from '../../../lib/intake/config';
import { accountView } from '../../../lib/auth/shell';
import { DEMO_CASES } from '../../../lib/review/demo';
import { SITE_NAME } from '../../site';
import { AccountMenu } from './account-menu';
import { DemoNotice } from './demo-notice';
import { LogoMark } from './logo-mark';
import { NavLinks, type NavGroup, type NavItem } from './nav-links';
import { PageCommandsProvider } from './page-commands';
import styles from './shell.module.css';
import { TopBar } from './top-bar';

// App frame (ADR-0011): dark brand sidebar on desktop, sticky top bar with breadcrumb, command palette,
// language and theme. On phones the sidebar is hidden and the top bar shows the logo and a menu button
// that opens the same navigation in a drawer. Pages render inside <main id="main"> (the skip link target).

export async function AppShell({ children }: { children: ReactNode }) {
  const t = await getTranslations('shell');
  const locale = parseLocale(await getLocale());
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);

  const account = await accountView();
  const tAccount = await getTranslations('account');

  const home: NavItem = { href: '/', label: t('home'), icon: 'home' };
  const groups: NavGroup[] = [
    {
      label: t('demos'),
      items: [
        home,
        // Only while uploads are switched on (ADR-0013): no link to a route that answers 404.
        ...(uploadsEnabled(process.env)
          ? [{ href: '/demo/upload', label: t('upload'), icon: 'document' as const }]
          : []),
        ...DEMO_CASES.map((demo) => ({
          href: `/demo/review/${demo.id}`,
          label: demo.master.seller.name,
          icon: 'invoice' as const,
        })),
      ],
    },
    {
      label: tAccount('menu'),
      items: account
        ? [
            // Only while uploads are switched on (ADR-0013), and only for roles that may upload.
            ...(account.tenantId !== null && can(account.role, 'invoice.read')
              ? [
                  {
                    href: '/invoices',
                    label: tAccount('invoices'),
                    icon: 'invoice' as const,
                  },
                ]
              : []),
            ...(account.tenantId !== null &&
            uploadsEnabled(process.env) &&
            can(account.role, 'upload.create')
              ? [
                  {
                    href: '/invoices/new',
                    label: tAccount('uploadInvoice'),
                    icon: 'invoice' as const,
                  },
                ]
              : []),
            ...(account.canReadCompany
              ? [
                  {
                    href: '/settings/company',
                    label: tAccount('companyData'),
                    icon: 'document' as const,
                  },
                  {
                    href: '/settings/numbers',
                    label: tAccount('numbers'),
                    icon: 'document' as const,
                  },
                  {
                    href: '/settings/templates',
                    label: tAccount('templates'),
                    icon: 'document' as const,
                  },
                ]
              : []),
            ...(account.canReadTeam
              ? [{ href: '/settings/team', label: tAccount('team'), icon: 'approved' as const }]
              : []),
            ...(account.tenantId === null
              ? [{ href: '/onboarding', label: tAccount('newCompany'), icon: 'pen' as const }]
              : []),
          ]
        : [{ href: '/login', label: tAccount('signIn'), icon: 'approved' as const }],
    },
    {
      label: t('system'),
      items: [{ href: '/styleguide', label: t('styleguide'), icon: 'palette' }],
    },
  ];

  return (
    <PageCommandsProvider>
      <div className={styles['app']}>
        <aside className={styles['sidebar']}>
          <Link href="/" className={styles['logo']}>
            <LogoMark />
            <span>{SITE_NAME}</span>
          </Link>
          <NavLinks groups={groups} label={t('navLabel')} />
          {account ? <AccountMenu account={account} /> : null}
          <DemoNotice badge={t('demoBadge')} note={t('demoNote')} />
        </aside>
        <div className={styles['column']}>
          <TopBar
            groups={groups}
            home={home}
            theme={theme}
            locale={locale}
            account={account ? <AccountMenu account={account} /> : null}
          />
          <main id="main" className={styles['main']}>
            {children}
          </main>
        </div>
      </div>
    </PageCommandsProvider>
  );
}
