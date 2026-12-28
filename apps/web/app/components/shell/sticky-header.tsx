'use client';

import { type ReactNode, useLayoutEffect, useRef } from 'react';

import styles from './shell.module.css';

// Top bar and demo banner stick together as one block, so neither slides under the other. The block's height changes
// (the banner wraps, the bot check opens), so it is measured: sticky panes below it and jumps to an anchor or a focused
// field use --header-height (tokens.css has the height without a banner as the default).

export function StickyHeader({ children }: { readonly children: ReactNode }) {
  const block = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = block.current;
    if (!el) return;
    const root = document.documentElement;
    const measure = () => {
      root.style.setProperty('--header-height', `${String(el.offsetHeight)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--header-height');
    };
  }, []);
  return (
    <div ref={block} className={styles['stickyHeader']} data-app-header="">
      {children}
    </div>
  );
}
