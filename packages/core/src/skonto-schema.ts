import { z } from 'zod';

import { parseScaledDecimal } from './decimal.js';

// The Skonto shapes, on their own so that the invoice contract can use them (skonto.ts uses the contracts).

/** Percent with up to 2 decimals, above 0 and below 100, as a machine decimal string ("2", "2.5"). */
export const SkontoPercentSchema = z.string().refine(
  (s) => {
    const parsed = parseScaledDecimal(s, 2, false);
    return parsed.ok && parsed.value > 0n && parsed.value < 10_000n;
  },
  { error: 'invalid Skonto percentage (above 0, below 100, up to 2 decimals)' },
);

export const SkontoLevelSchema = z.strictObject({
  /** Days from the issue date within which the discount applies. */
  days: z.number().int().min(1).max(365),
  percent: SkontoPercentSchema,
});

export const SKONTO_MAX_LEVELS = 2;
export const SkontoSchema = z.array(SkontoLevelSchema).max(SKONTO_MAX_LEVELS);
export type SkontoLevel = z.infer<typeof SkontoLevelSchema>;
