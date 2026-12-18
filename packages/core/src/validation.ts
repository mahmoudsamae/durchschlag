import { z } from 'zod';

// What the validation job (ADR-0017) stores about a rejected draft: rule ids with the plain-German text when a
// package knows the rule, else the validator's own words (cut short). The UI maps a bare rule id to German with its
// own registry. Never invoice values: a KoSIT message may quote one, so `technical` is only kept for rules nobody
// has a text for, and only up to 300 characters.

export const VALIDATION_STAGES = [
  'checks',
  'dates',
  'xml',
  'kosit',
  'gotenberg',
  'mustang',
] as const;
export type ValidationStage = (typeof VALIDATION_STAGES)[number];

export const ValidationFindingSchema = z.strictObject({
  ruleId: z.string().min(1).max(80),
  stage: z.enum(VALIDATION_STAGES),
  message: z.strictObject({ de: z.string().max(600), en: z.string().max(600) }).optional(),
  technical: z.string().max(300).optional(),
  /** Form path of the field that fixes it, when known. */
  target: z.string().max(60).optional(),
});
export type ValidationFinding = z.infer<typeof ValidationFindingSchema>;

export const ValidationFindingsSchema = z.array(ValidationFindingSchema).max(100);
