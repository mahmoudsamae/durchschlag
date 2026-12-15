'use client';

import { useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { useId } from 'react';

import { DURATION_MS, EASE, seconds } from '../motion.js';
import { cx } from './cx.js';
import styles from './Stamp.module.css';

export interface StampProps {
  /** Main word, e.g. "GEPRÜFT" (from the message file). */
  readonly label: string;
  /** Second line, e.g. "EN 16931". */
  readonly detail: string;
  /** Optional small third line, e.g. a date. */
  readonly note?: string;
  readonly tone?: 'approved' | 'rejected';
  /**
   * Plays the landing once on mount: a short press, then the ink settles. Off by default (static stamp).
   * With reduced motion it is a plain fade.
   */
  readonly landing?: boolean;
  readonly className?: string;
}

const PRESS_AT = 0.7;

/**
 * The rubber stamp, drawn as our own SVG: a double frame, letters in mono, uneven ink.
 * The ink texture is an SVG filter (noise displaces the edges and leaves small gaps), no image.
 */
export function Stamp({
  label,
  detail,
  note,
  tone = 'approved',
  landing = false,
  className,
}: StampProps) {
  const inkId = `${useId().replace(/:/g, '')}-ink`;
  const reduce = useReducedMotion() ?? false;
  const stamp = seconds(DURATION_MS.stamp);

  const press = !landing
    ? {}
    : reduce
      ? {
          initial: { opacity: 0 },
          animate: { opacity: 1 },
          transition: { duration: seconds(DURATION_MS.base) },
        }
      : {
          initial: { opacity: 0, scale: 1.5 },
          animate: { opacity: 1, scale: [1.5, 0.95, 1] },
          transition: { duration: stamp, times: [0, PRESS_AT, 1], ease: EASE.out },
        };
  const ink =
    !landing || reduce
      ? {}
      : {
          initial: { opacity: 0.5 },
          animate: { opacity: 1 },
          transition: {
            delay: stamp * PRESS_AT,
            duration: seconds(DURATION_MS.slow),
            ease: EASE.out,
          },
        };

  return (
    <m.span className={cx(styles['frame'], className)} {...press}>
      <svg
        className={cx(styles['stamp'], styles[tone])}
        viewBox="0 0 260 128"
        role="img"
        aria-label={[label, detail, note].filter(Boolean).join(', ')}
      >
        <defs>
          <filter id={inkId} x="-5%" y="-5%" width="110%" height="110%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.75"
              numOctaves="2"
              seed="7"
              result="noise"
            />
            <feDisplacementMap in="SourceGraphic" in2="noise" scale="2.2" result="rough" />
            <feColorMatrix
              in="noise"
              type="matrix"
              values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -3.2 2.35"
              result="gaps"
            />
            <feComposite in="rough" in2="gaps" operator="in" />
          </filter>
        </defs>
        <m.g filter={`url(#${inkId})`} fill="none" stroke="currentColor" {...ink}>
          <rect x="6" y="6" width="248" height="116" rx="5" strokeWidth="4" />
          <rect x="14" y="14" width="232" height="100" rx="2" strokeWidth="1.5" />
          <line x1="34" y1="76" x2="226" y2="76" strokeWidth="1.5" />
          <g fill="currentColor" stroke="none" className={styles['letters']}>
            <text
              x="130"
              y="62"
              textAnchor="middle"
              className={styles['label']}
              textLength="196"
              lengthAdjust="spacingAndGlyphs"
            >
              {label}
            </text>
            <text x="130" y={note ? 96 : 102} textAnchor="middle" className={styles['detail']}>
              {detail}
            </text>
            {note ? (
              <text x="130" y="110" textAnchor="middle" className={styles['note']}>
                {note}
              </text>
            ) : null}
          </g>
        </m.g>
      </svg>
    </m.span>
  );
}
