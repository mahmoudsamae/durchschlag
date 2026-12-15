'use client';

import { useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { useId } from 'react';

import { DURATION_MS, EASE, seconds } from '../motion.js';
import { cx } from './cx.js';
import styles from './Seal.module.css';

export interface SealProps {
  /** The verdict word, e.g. "GEPRÜFT" or "ABGELEHNT" (from the message file). */
  readonly label: string;
  /** What it refers to: the standard when approved, the first rule ID when rejected. */
  readonly detail: string;
  /** Text around the ring after the label, e.g. "EN 16931 · KOSIT". */
  readonly ring: string;
  readonly tone?: 'approved' | 'rejected';
  /** Stamps in once on mount, with a ripple. Off by default; reduced motion never animates. */
  readonly landing?: boolean;
  readonly className?: string;
}

// The circular seal of the review screen (ADR-0011): the verdict word and the ring text run around the edge,
// the middle holds a check (approved) or a cross and the rule ID (rejected). Drawn as our own SVG; the text on
// the ring is real text on a circular path, so it scales and stays sharp. One accessible name, "label, detail".

const R_TEXT = 47;

export function Seal({
  label,
  detail,
  ring,
  tone = 'approved',
  landing = false,
  className,
}: SealProps) {
  const pathId = `${useId().replace(/:/g, '')}-ring`;
  const reduce = useReducedMotion() ?? false;
  const animate = landing && !reduce;
  const duration = seconds(DURATION_MS.seal);
  const circumference = 2 * Math.PI * R_TEXT;

  return (
    <span className={cx(styles['seal'], styles[tone], className)}>
      {animate ? (
        <m.span
          className={styles['ripple']}
          aria-hidden="true"
          initial={{ scale: 0.6, opacity: 0.55 }}
          animate={{ scale: 1.5, opacity: 0 }}
          transition={{ delay: duration * 0.55, duration: duration * 1.4, ease: EASE.out }}
        />
      ) : null}
      <m.svg
        viewBox="0 0 120 120"
        role="img"
        aria-label={`${label}, ${detail}`}
        className={styles['svg']}
        {...(animate
          ? {
              initial: { scale: 1.8, opacity: 0, rotate: -24 },
              animate: { scale: 1, opacity: 1, rotate: -8 },
              transition: { duration, ease: EASE.spring },
            }
          : { style: { rotate: '-8deg' } })}
      >
        <defs>
          <path
            id={pathId}
            d={`M 60 ${String(60 - R_TEXT)} a ${String(R_TEXT)} ${String(R_TEXT)} 0 1 1 -0.01 0`}
          />
        </defs>
        <circle cx="60" cy="60" r="57" className={styles['fill']} />
        <circle cx="60" cy="60" r="57" className={styles['line']} strokeWidth="2.5" />
        <circle cx="60" cy="60" r="38" className={styles['line']} strokeWidth="1.25" />
        <text className={styles['ringText']}>
          <textPath
            href={`#${pathId}`}
            textLength={String(Math.floor(circumference) - 2)}
            lengthAdjust="spacingAndGlyphs"
          >
            {`${label} · ${ring} · `.repeat(2)}
          </textPath>
        </text>
        {tone === 'approved' ? (
          <path
            d="M42 61 l12 12 l24 -26"
            className={styles['line']}
            strokeWidth="7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <>
            <path
              d="M48 40 l24 24 M72 40 l-24 24"
              className={styles['line']}
              strokeWidth="6"
              strokeLinecap="round"
            />
            <text x="60" y="84" textAnchor="middle" className={styles['detail']}>
              {detail}
            </text>
          </>
        )}
      </m.svg>
    </span>
  );
}
