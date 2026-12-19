// Public API of @durchschlag/ai. Session 6 part 1: deterministic extraction only (Tiers 1a and 1b, ADR-0014); the
// model tiers (2 and 3) arrive in part 2 behind the same result type.

export const PACKAGE_NAME = '@durchschlag/ai';

export { emptyExtraction, ENGINE_VERSION, extractDeterministic } from './extract.js';
export { printedNumberOf } from './printed-number.js';
export type { DeterministicExtraction } from './extract.js';
export { CONFIDENCE, REVIEW_THRESHOLD, TOTALS_MISMATCH_CAP } from './rules/confidence.js';
export { RULES_VERSION } from './rules/lexicon.js';
export type { Locale } from './rules/parse.js';
export {
  applyTemplate,
  FINGERPRINT_VERSION,
  fingerprintOf,
  learnTemplate,
  TemplateMappingSchema,
} from './templates.js';
export type { TemplateMapping } from './templates.js';
export { visibleOnly } from './visible.js';
export type { VisibleModel } from './visible.js';
export * from './llm/index.js';
