'use client';

import type { HTMLAttributes, PointerEvent, ReactNode } from 'react';

import styles from './Card.module.css';
import { cx } from './cx.js';

// A panel on the ground: 12 px corners, hairline border, a soft two-layer shadow. A faint lime spotlight
// follows the pointer; the position goes into two CSS variables on the element, so React never re-renders
// for it. Pointer devices with hover only; reduced motion turns it off (both in CSS).

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  readonly as?: 'section' | 'article' | 'div' | 'aside';
  /** Heading in the card header, e.g. "Erkannte Felder". */
  readonly title?: ReactNode;
  /** Level of the title element. */
  readonly titleLevel?: 2 | 3;
  readonly titleId?: string;
  /** Right side of the header: a count, a link, a button. */
  readonly meta?: ReactNode;
  /** Footer row, e.g. the main actions. */
  readonly footer?: ReactNode;
  readonly padding?: 'none' | 'md';
  readonly spotlight?: boolean;
}

function track(event: PointerEvent<HTMLElement>) {
  const el = event.currentTarget;
  const box = el.getBoundingClientRect();
  el.style.setProperty('--spot-x', `${String(event.clientX - box.left)}px`);
  el.style.setProperty('--spot-y', `${String(event.clientY - box.top)}px`);
}

export function Card({
  as: Tag = 'section',
  title,
  titleLevel = 2,
  titleId,
  meta,
  footer,
  padding = 'md',
  spotlight = true,
  className,
  onPointerMove,
  children,
  ...rest
}: CardProps) {
  const Heading = titleLevel === 2 ? 'h2' : 'h3';
  return (
    <Tag
      className={cx(styles['card'], spotlight && styles['spotlight'], className)}
      onPointerMove={(event: PointerEvent<HTMLElement>) => {
        if (spotlight) track(event);
        onPointerMove?.(event);
      }}
      {...rest}
    >
      {title || meta ? (
        <header className={styles['header']}>
          {title ? (
            <Heading id={titleId} className={styles['title']}>
              {title}
            </Heading>
          ) : null}
          {meta ? <div className={styles['meta']}>{meta}</div> : null}
        </header>
      ) : null}
      <div className={cx(styles['body'], padding === 'md' && styles['padded'])}>{children}</div>
      {footer ? <footer className={styles['footer']}>{footer}</footer> : null}
    </Tag>
  );
}
