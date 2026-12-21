import {
  useId,
  type HTMLAttributes,
  type ReactNode,
  type TdHTMLAttributes,
  type ThHTMLAttributes,
} from 'react';

import { cx } from './cx.js';
import styles from './Table.module.css';

export interface TableProps extends HTMLAttributes<HTMLTableElement> {
  /** Visible caption; every table needs one (or an aria-label). */
  readonly caption?: ReactNode;
  /** Extra class for the scrolling frame (a height limit for a sticky header). */
  readonly frameClassName?: string | undefined;
  readonly children: ReactNode;
}

/**
 * A plain data table. On narrow screens it scrolls horizontally inside its own frame; the frame is a
 * focusable region named by the caption, so keyboard users can scroll it too (WCAG 2.1.1).
 */
export function Table({ caption, className, frameClassName, children, ...rest }: TableProps) {
  const captionId = useId();
  return (
    <div
      className={cx(styles['frame'], frameClassName)}
      role="region"
      tabIndex={0}
      {...(caption ? { 'aria-labelledby': captionId } : { 'aria-label': rest['aria-label'] })}
    >
      <table className={cx(styles['table'], className)} {...rest}>
        {caption ? (
          <caption id={captionId} className={styles['caption']}>
            {caption}
          </caption>
        ) : null}
        {children}
      </table>
    </div>
  );
}

interface CellOptions {
  /** Amount or other number: right-aligned, mono, tabular figures. */
  readonly numeric?: boolean;
}

export function TableHeaderCell({
  numeric = false,
  className,
  scope = 'col',
  ...rest
}: ThHTMLAttributes<HTMLTableCellElement> & CellOptions) {
  return (
    <th
      scope={scope}
      className={cx(styles['th'], numeric && styles['numeric'], className)}
      {...rest}
    />
  );
}

export function TableCell({
  numeric = false,
  className,
  ...rest
}: TdHTMLAttributes<HTMLTableCellElement> & CellOptions) {
  return <td className={cx(styles['td'], numeric && styles['numeric'], className)} {...rest} />;
}
