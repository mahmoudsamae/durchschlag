'use client';

import { usePathname } from 'next/navigation';

import styles from './shell.module.css';

// "Demo-Modus": fictitious sample data, no invoice is sent. It belongs to the /demo pages. Everywhere else (the sign-in,
// the settings of a real company) it would say something untrue, so it renders nothing there.

export function DemoNotice({ badge, note }: { readonly badge: string; readonly note: string }) {
  const pathname = usePathname();
  if (pathname !== '/demo' && !pathname.startsWith('/demo/')) return null;
  return (
    <div className={styles['demoCard']}>
      <p className={styles['demoBadge']}>
        <span className={styles['demoDot']} aria-hidden="true" />
        {badge}
      </p>
      <p className={styles['demoNote']}>{note}</p>
    </div>
  );
}
