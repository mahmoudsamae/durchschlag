'use client';

import { Icon, type IconName } from '@durchschlag/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useId, useState } from 'react';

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
  /** Starts closed behind a button; opens by itself while one of its pages is the current one. */
  readonly collapsible?: boolean;
}

function Group({ group, onNavigate }: { group: NavGroup; onNavigate?: (() => void) | undefined }) {
  const pathname = usePathname();
  const listId = useId();
  const holdsCurrent = group.items.some((item) => item.href === pathname);
  const [open, setOpen] = useState(false);
  const expanded = !group.collapsible || open || holdsCurrent;
  return (
    <div className={styles['navGroup']}>
      {group.collapsible ? (
        <button
          type="button"
          className={styles['navGroupToggle']}
          aria-expanded={expanded}
          aria-controls={listId}
          // The group holding the current page stays open: closing it would hide where you are.
          {...(holdsCurrent ? { 'aria-disabled': true } : {})}
          onClick={() => {
            if (!holdsCurrent) setOpen((value) => !value);
          }}
        >
          <span>{group.label}</span>
          <Icon name={expanded ? 'caretDown' : 'caretRight'} size="sm" />
        </button>
      ) : (
        <p className={styles['navGroupLabel']}>{group.label}</p>
      )}
      <ul id={listId} className={styles['navList']} hidden={!expanded}>
        {group.items.map((item) => (
          <li key={item.href}>
            <NavLink item={item} onNavigate={onNavigate} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function NavLink({ item, onNavigate }: { item: NavItem; onNavigate?: (() => void) | undefined }) {
  const pathname = usePathname();
  return (
    <Link
      href={item.href}
      className={styles['navLink']}
      {...(onNavigate ? { onClick: onNavigate } : {})}
      {...(pathname === item.href ? { 'aria-current': 'page' as const } : {})}
    >
      <Icon name={item.icon} size="sm" />
      <span className={styles['navText']}>{item.label}</span>
    </Link>
  );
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
  return (
    <nav aria-label={label} className={styles['nav']}>
      {groups.map((group) => (
        <Group key={group.label} group={group} onNavigate={onNavigate} />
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
