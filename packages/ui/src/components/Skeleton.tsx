'use client';

import type { CSSProperties } from 'react';

import { cx } from './cx.js';
import { useInView } from './in-view.js';
import styles from './Skeleton.module.css';

export interface SkeletonProps {
  /** CSS length, e.g. "12rem" or "60%". */
  readonly width?: string;
  readonly height?: string;
  readonly variant?: 'line' | 'block';
  readonly className?: string;
}

/**
 * A placeholder while content loads. Decorative: the container that loads sets `aria-busy` and
 * announces the result, the skeleton itself is hidden from assistive technology. It breathes only while
 * it is on screen.
 */
export function Skeleton({ width, height, variant = 'line', className }: SkeletonProps) {
  const style: CSSProperties = { inlineSize: width, blockSize: height };
  const inView = useInView();
  return (
    <span
      aria-hidden="true"
      className={cx(styles['skeleton'], styles[variant], className)}
      style={style}
      {...inView}
    />
  );
}
