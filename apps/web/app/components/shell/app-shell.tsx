import { can } from '@durchschlag/core';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

import { parseLocale, parseTheme, THEME_COOKIE } from '../../../i18n/preferences';
import { uploadsEnabled } from '../../../lib/intake/config';
import { accountView } from '../../../lib/auth/shell';
import { minutesLeft } from '../../../lib/demo/limits';
import { TURNSTILE_ACTION, turnstileConfig } from '../../../lib/demo/turnstile';
import { DemoBanner } from '../../demo/banner';
import { SITE_NAME } from '../../site';
import { AccountMenu } from './account-menu';
import { LogoMark } from './logo-mark';
import { TourProvider } from '../tour/tour';
import { NavLinks, type NavGroup, type NavItem } from './nav-links';
import { PageCommandsProvider } from './page-commands';
import styles from './shell.module.css';
import { StickyHeader } from './sticky-header';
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

  const uploads = account !== null && uploadsEnabled(process.env, account.kind);
  const company = account !== null && account.tenantId !== null ? account : null;
  const system: NavGroup = {
    label: t('system'),
    items: [
      ...(account?.operator
        ? [{ href: '/operator', label: t('operator'), icon: 'system' as const }]
        : []),
      { href: '/styleguide', label: t('styleguide'), icon: 'palette' },
    ],
  };

  // With a company (a real one or a demo sandbox): the same navigation for both.
  if (company) {
    const home: NavItem = { href: '/', label: t('overview'), icon: 'home' };
    const all: NavGroup[] = [
      {
        label: tAccount('company'),
        items: [
          home,
          ...(can(company.role, 'invoice.read')
            ? [{ href: '/invoices', label: tAccount('invoices'), icon: 'invoice' as const }]
            : []),
          ...(can(company.role, 'incoming.read')
            ? [{ href: '/incoming', label: tAccount('incoming'), icon: 'download' as const }]
            : []),
          ...(company.canReadCustomers
            ? [{ href: '/customers', label: tAccount('customers'), icon: 'customers' as const }]
            : []),
          // Only while uploads are switched on (ADR-0013), and only for roles that may upload.
          ...(uploads && can(company.role, 'upload.create')
            ? [{ href: '/invoices/new', label: t('uploadShort'), icon: 'upload' as const }]
            : []),
        ],
      },
      {
        label: tAccount('settings'),
        items: [
          ...(company.canReadCompany
            ? [
                {
                  href: '/settings/company',
                  label: tAccount('companyData'),
                  icon: 'building' as const,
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
          ...(company.canReadTeam
            ? [{ href: '/settings/team', label: tAccount('team'), icon: 'users' as const }]
            : []),
          ...(company.canReadBilling
            ? [{ href: '/settings/billing', label: tAccount('billing'), icon: 'settings' as const }]
            : []),
        ],
      },
      system,
    ];
    return frame(
      all.filter((group) => group.items.length > 0),
      home,
    );
  }

  // Signed out, or signed in without a company yet.
  const home: NavItem = { href: '/', label: t('home'), icon: 'home' };
  const groups: NavGroup[] = [
    {
      label: t('demos'),
      items: [
        home,
        ...(account ? [] : [{ href: '/demo', label: t('demoStart'), icon: 'invoice' as const }]),
      ],
    },
    {
      label: tAccount('menu'),
      items: account
        ? [{ href: '/onboarding', label: tAccount('newCompany'), icon: 'pen' as const }]
        : [{ href: '/login', label: tAccount('signIn'), icon: 'approved' as const }],
    },
    system,
  ];
  return frame(groups, home);

  function frame(groups: NavGroup[], home: NavItem) {
    return (
      <PageCommandsProvider>
        <TourProvider available={company !== null}>
          <div className={styles['app']}>
            <aside className={styles['sidebar']}>
              <Link href="/" className={styles['logo']}>
                <LogoMark />
                <span>{SITE_NAME}</span>
              </Link>
              <NavLinks groups={groups} label={t('navLabel')} />
              {account ? <AccountMenu account={account} /> : null}
            </aside>
            <div className={styles['column']}>
              <StickyHeader>
                <TopBar
                  groups={groups}
                  home={home}
                  theme={theme}
                  locale={locale}
                  account={account ? <AccountMenu account={account} /> : null}
                />
                {account?.demo ? (
                  <DemoBanner
                    expiresAt={account.demo.expiresAt.toISOString()}
                    minutesLeft={minutesLeft(account.demo.expiresAt, new Date())}
                    ready={account.demo.ready}
                    incomplete={account.demo.incomplete}
                    siteKey={turnstileConfig().siteKey}
                    action={TURNSTILE_ACTION}
                  />
                ) : null}
              </StickyHeader>
              <main id="main" className={styles['main']}>
                {children}
              </main>
            </div>
          </div>
        </TourProvider>
      </PageCommandsProvider>
    );
  }
}
