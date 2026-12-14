import { z } from 'zod';

/** Free text: trimmed, not empty, bounded. Shared by all contracts. */
export const TextSchema = z.string().trim().min(1).max(1000);
