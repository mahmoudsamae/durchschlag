import type { ConfidenceReason } from '@durchschlag/core';

// Confidence rules of the deterministic tiers (ADR-0014). Explicit and few, so a reviewer can predict them:
//
//   0.95  template locator matched, format valid             (template_locator)
//   0.9   label found and format valid                       (label_and_format)
//   0.6   value valid, but the locale had to be guessed      (locale_guessed)
//   0.6   value valid, found by position, not by its label   (position_only)
//   0.5   value valid, but the label is ambiguous            (label_ambiguous)
//   0.5   date could be read two ways                        (date_ambiguous)
//   0.7   value read by a model (ai_extracted), 0.4 when it disagrees with a confident rule value (ai_disagrees):
//         always below the threshold, and the review screen asks for a look at every AI value anyway (ADR-0015)
//   ≤0.5  the printed totals do not reconcile with the lines (totals_mismatch, a cap applied after extraction)
//
// The review screen highlights everything below REVIEW_THRESHOLD (0.8, apps/web/lib/review/model.ts
// LOW_CONFIDENCE): every rule value under 0.9 must be looked at. Nothing is accepted automatically.

export const CONFIDENCE: Readonly<Record<Exclude<ConfidenceReason, 'totals_mismatch'>, number>> = {
  template_locator: 0.95,
  label_and_format: 0.9,
  locale_guessed: 0.6,
  position_only: 0.6,
  label_ambiguous: 0.5,
  date_ambiguous: 0.5,
  ai_extracted: 0.7,
  ai_disagrees: 0.4,
  // No value is stored for it: the document type is left for the reviewer to choose (ADR-0017).
  self_billing_title: 0.5,
};

export const TOTALS_MISMATCH_CAP = 0.5;

export const REVIEW_THRESHOLD = 0.8;

/** The lowest confidence among the reasons that apply. */
export function confidenceOf(reasons: readonly ConfidenceReason[]): number {
  let c = 1;
  for (const r of reasons)
    c = Math.min(c, r === 'totals_mismatch' ? TOTALS_MISMATCH_CAP : CONFIDENCE[r]);
  return c === 1 ? CONFIDENCE.label_and_format : c;
}
