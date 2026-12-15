import type { ReactNode } from 'react';

import { cx } from './cx.js';
import { Icon } from './Icon.js';
import styles from './MarginNote.module.css';

export interface MarginNoteProps {
  readonly children: ReactNode;
  readonly id?: string | undefined;
  /** Optional rule or field reference, e.g. "BR-CO-15", set in mono before the note. */
  readonly reference?: string;
  readonly className?: string;
}

/** An error note in plain words below a field or in a list: warning mark, optional rule ID, the text. */
export function MarginNote({ children, id, reference, className }: MarginNoteProps) {
  return (
    <p id={id} className={cx(styles['note'], className)}>
      <Icon name="warning" size="sm" className={styles['mark']} />
      <span className={styles['body']}>
        {reference ? <span className={styles['reference']}>{reference}</span> : null}
        {children}
      </span>
    </p>
  );
}
