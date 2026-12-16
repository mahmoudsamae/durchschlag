'use client';

import { Icon, type IconName } from '@durchschlag/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import styles from './shell.module.css';

// Only routes that exist (no placeholder links). The same list feeds the sidebar, the mobile menu, the
// breadcrumb and the command palette.

export interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: IconName;
}

export interface NavGroup {
  readonly label: string;
  readonly items: readonly NavItem[];
}

export function NavLinks({
  groups,
  label,
  onNavigate,
}: {
  groups: readonly NavGroup[];
  label: string;
  /** Called when a link is followed (the mobile menu closes itself). */
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  return (
    <nav aria-label={label} className={styles['nav']}>
      {groups.map((group) => (
        <div key={group.label} className={styles['navGroup']}>
          <p className={styles['navGroupLabel']}>{group.label}</p>
          <ul className={styles['navList']}>
            {group.items.map((item) => {
              const current = pathname === item.href;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className={styles['navLink']}
                    {...(onNavigate ? { onClick: onNavigate } : {})}
                    {...(current ? { 'aria-current': 'page' as const } : {})}
                  >
                    <Icon name={item.icon} size="sm" />
                    <span className={styles['navText']}>{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function Breadcrumb({
  groups,
  home,
  label,
}: {
  groups: readonly NavGroup[];
  home: NavItem;
  label: string;
}) {
  const pathname = usePathname();
  const page = groups.flatMap((g) => g.items).find((i) => i.href === pathname);
  const trail = page && page.href !== home.href ? [home, page] : [home];
  return (
    <nav aria-label={label} className={styles['breadcrumb']}>
      <ol>
        {trail.map((item, index) =>
          index === trail.length - 1 ? (
            <li key={item.href} aria-current="page" className={styles['crumbCurrent']}>
              {item.label}
            </li>
          ) : (
            <li key={item.href}>
              <Link href={item.href}>{item.label}</Link>
              <Icon name="caretRight" size="sm" tone="muted" />
            </li>
          ),
        )}
      </ol>
    </nav>
  );
}
