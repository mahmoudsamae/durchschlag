import type { ReactNode } from 'react';

import styles from './MarginNote.module.css';
import { cx } from './cx.js';

export interface MarginNoteProps {
  readonly children: ReactNode;
  readonly id?: string | undefined;
  /** Optional rule or field reference, e.g. "BR-CO-15", set in mono before the note. */
  readonly reference?: string;
  readonly className?: string;
}

/** The red-pen note: an error written in the margin, in plain words, with a pen stroke beside it. */
export function MarginNote({ children, id, reference, className }: MarginNoteProps) {
  return (
    <p id={id} className={cx(styles['note'], className)}>
      <svg className={styles['stroke']} viewBox="0 0 12 40" aria-hidden="true" focusable="false">
        <path d="M7 2c-3 6 1 11-2 18s2 12-1 18" />
      </svg>
      <span className={styles['body']}>
        {reference ? <span className={styles['reference']}>{reference}</span> : null}
        {children}
      </span>
    </p>
  );
}
