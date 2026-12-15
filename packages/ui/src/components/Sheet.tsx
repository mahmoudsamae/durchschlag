import type { HTMLAttributes, ReactNode } from 'react';

import { cx } from './cx.js';
import styles from './Sheet.module.css';

export interface SheetProps extends HTMLAttributes<HTMLElement> {
  readonly as?: 'div' | 'section' | 'article';
  /** Draws the faint 12-column hairline grid behind the content. */
  readonly ruled?: boolean;
  readonly padding?: 'none' | 'md' | 'lg';
  readonly children: ReactNode;
}

/** A sheet of paper. Always light, also on the dark desk, so invoices read as paper. */
export function Sheet({
  as: Tag = 'div',
  ruled = false,
  padding = 'lg',
  className,
  children,
  ...rest
}: SheetProps) {
  return (
    <Tag
      data-surface="sheet"
      className={cx(styles['sheet'], styles[`pad-${padding}`], ruled && styles['ruled'], className)}
      {...rest}
    >
      {children}
    </Tag>
  );
}
