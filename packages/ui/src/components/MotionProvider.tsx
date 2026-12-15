'use client';

import { LazyMotion, MotionConfig } from 'motion/react';
import type { ReactNode } from 'react';

const loadFeatures = () => import('./motion-features.js').then((mod) => mod.default);

/**
 * Wrap the app once. LazyMotion loads the animation features after the page is interactive, and `strict`
 * allows only the small `m` components (ADR-0010). `reducedMotion="user"` drops transform animations when
 * the visitor asks for reduced motion; our components additionally switch to plain fades (useReducedMotion).
 * Our components animate only after a user action or a state change (the first render never animates),
 * so nothing on first paint waits for the features.
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={loadFeatures} strict>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </LazyMotion>
  );
}
