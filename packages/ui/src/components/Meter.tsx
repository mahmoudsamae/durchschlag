import { useId } from 'react';

import { cx } from './cx.js';
import styles from './Meter.module.css';

export interface MeterProps {
  /** What is counted, e.g. "Rechnungen in diesem Monat". */
  readonly label: string;
  readonly value: number;
  readonly max: number;
  /** The same as text, e.g. "3 von 5". Shown next to the label and read out instead of the bare number. */
  readonly text: string;
  readonly className?: string;
}

/**
 * How much of a limit is used. The text carries the meaning; the bar repeats it. A full bar changes its color AND gets
 * a mark at the end, so it never depends on color alone. A value above the limit (after a downgrade) stays full.
 */
export function Meter({ label, value, max, text, className }: MeterProps) {
  const id = useId();
  const filled = max > 0 ? Math.min(Math.max(value / max, 0), 1) : 1;
  return (
    <div className={cx(styles['meter'], className)}>
      <div className={styles['row']}>
        <span id={id} className={styles['label']}>
          {label}
        </span>
        <span className={styles['text']} aria-hidden="true">
          {text}
        </span>
      </div>
      <div
        role="meter"
        aria-labelledby={id}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.min(Math.max(value, 0), max)}
        aria-valuetext={text}
        className={styles['track']}
        data-full={filled >= 1 ? '' : undefined}
      >
        <span className={styles['fill']} style={{ inlineSize: `${String(filled * 100)}%` }} />
      </div>
    </div>
  );
}
