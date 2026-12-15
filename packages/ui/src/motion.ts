// Motion tokens for the motion library (milliseconds and cubic-bezier points). They mirror the CSS tokens
// --duration-* and --ease-* in styles/tokens.css; motion.test.ts keeps both in sync.

export const DURATION_MS = {
  fast: 120,
  base: 200,
  slow: 320,
  seal: 520,
  count: 600,
} as const;

export const EASE = {
  out: [0.2, 0, 0, 1],
  in: [0.4, 0, 1, 1],
  spring: [0.34, 1.56, 0.64, 1],
} as const;

/** Seconds, as the motion library expects. */
export const seconds = (ms: number): number => ms / 1000;
