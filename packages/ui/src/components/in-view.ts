'use client';

import { useCallback, useRef, useState } from 'react';

/**
 * Whether an element is on screen, for animations that may only run while someone can see them (ADR-0011).
 * Spread `{ ref, 'data-inview' }` onto the element; its CSS pauses the animation without `data-inview`.
 * Before hydration, and where IntersectionObserver is missing, the attribute is absent: paused, not running.
 */
export function useInView(): {
  readonly ref: (node: Element | null) => void;
  readonly 'data-inview': '' | undefined;
} {
  const [visible, setVisible] = useState(false);
  const observer = useRef<IntersectionObserver | null>(null);
  const ref = useCallback((node: Element | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    observer.current = new IntersectionObserver(([entry]) => {
      setVisible(entry?.isIntersecting ?? false);
    });
    observer.current.observe(node);
  }, []);
  return { ref, 'data-inview': visible ? '' : undefined };
}
