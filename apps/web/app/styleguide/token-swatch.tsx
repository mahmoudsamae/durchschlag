'use client';

import { useEffect, useRef, useState } from 'react';

import styles from './styleguide.module.css';

/** A color token with its current value, read from the browser so it follows the theme. */
export function TokenSwatch({ token }: { token: string }) {
  const chip = useRef<HTMLSpanElement>(null);
  const [value, setValue] = useState('');

  useEffect(() => {
    const read = () => {
      if (chip.current) setValue(getComputedStyle(chip.current).backgroundColor);
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => {
      observer.disconnect();
    };
  }, []);

  return (
    <li className={styles['swatch']}>
      <span ref={chip} className={styles['chip']} style={{ backgroundColor: `var(${token})` }} />
      <code className={styles['tokenName']}>{token}</code>
      <code className={styles['tokenValue']}>{toHex(value)}</code>
    </li>
  );
}

/** "rgb(30, 42, 68)" -> "#1E2A44". Leaves anything else as it is. */
export function toHex(rgb: string): string {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgb);
  if (!m) return rgb;
  return `#${[m[1], m[2], m[3]].map((c) => Number(c).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}
