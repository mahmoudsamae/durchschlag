import { checkFinalizeDates, germanToday, wantsXrechnung, xrechnungOffer } from '@durchschlag/core';
import { type BuildError, buildEInvoice, localServices } from '@durchschlag/einvoice';

import type { FakeOutcome } from '../pipeline/mode';
import { targetOfFinding } from './model';
import { RULE_TARGETS, ruleText } from './rule-texts';
import { demoCase, type ReviewSubject } from './demo';
import { draftInvoiceFor, REVIEW_FORMAT } from './server';

// "Prüfen": the real release pipeline of ADR-0009 for the current draft (core checks -> XML -> KoSIT -> Gotenberg
// -> Mustang), on the server. The result is a verdict for the stamp, never a fake one: if a service cannot be
// reached, the reviewer gets a calm message and no stamp at all.

/**
 * One finding for the red pen. Plain German (and English) whenever core knows the rule; a validator message for a
 * rule core does not implement is kept as it is, shown as a secondary technical note.
 */
export type StampFinding = {
  readonly ruleId: string;
  /** Form path of the field that fixes it, when we know it. */
  readonly target?: string;
} & (
  | { readonly message: { readonly de: string; readonly en: string } }
  | { readonly technical: string }
);

export type ValidationResult =
  | { readonly status: 'passed' }
  | {
      readonly status: 'rejected';
      /** The first rule id, printed on the stamp. */
      readonly ruleId: string;
      readonly findings: readonly StampFinding[];
    }
  | { readonly status: 'unavailable' | 'busy' | 'incomplete' };

/** Pipeline stage without rule ids (XML, PDF/A residual, wrong KoSIT scenario): a label for the stamp instead. */
const STAGE_LABEL: Readonly<Record<BuildError['stage'], string>> = {
  checks: 'PRÜFREGELN',
  xml: 'XML',
  kosit: 'KOSIT',
  gotenberg: 'PDF/A-3',
  mustang: 'MUSTANG',
};

/** A KoSIT or Mustang finding: core's plain text if core knows the rule, else the validator's own words. */
export function validatorFinding(ruleId: string, text: string): StampFinding {
  const known = ruleText(ruleId);
  if (!known) return { ruleId, technical: text };
  const target = RULE_TARGETS[ruleId as keyof typeof RULE_TARGETS];
  return target === undefined ? { ruleId, message: known } : { ruleId, message: known, target };
}

/** A failed build -> the verdict. Unreachable services are not a rejection. */
export function resultOfBuildError(error: BuildError): ValidationResult {
  if ('reason' in error && error.reason === 'unavailable') return { status: 'unavailable' };
  const findings: StampFinding[] =
    error.stage === 'checks'
      ? error.findings.map((f): StampFinding => {
          const target = targetOfFinding(f.path);
          return target === undefined
            ? { ruleId: f.ruleId, message: f.message }
            : { ruleId: f.ruleId, message: f.message, target };
        })
      : error.stage === 'kosit' || error.stage === 'mustang'
        ? (error.report?.findings ?? [])
            .filter((f) => f.level === 'error')
            .map((f) => validatorFinding(f.id, f.text))
        : [];
  return {
    status: 'rejected',
    ruleId: error.ruleIds[0] ?? STAGE_LABEL[error.stage],
    findings,
  };
}

/**
 * KoSIT's answer for the fake rejection (browser tests only), in the shape and words the KoSIT report really uses:
 * one rule core knows and one it does not. It goes through the same mapping as a real rejection.
 */
export const FAKE_KOSIT_REJECTION: BuildError = {
  stage: 'kosit',
  reason: 'rejected',
  ruleIds: ['BR-CO-10', 'PEPPOL-EN16931-R001'],
  report: {
    accepted: false,
    scenario: 'EN16931 (CII)',
    raw: '',
    findings: [
      {
        id: 'BR-CO-10',
        level: 'error',
        text: '[BR-CO-10]-Sum of Invoice line net amount (BT-106) = Σ Invoice line net amount (BT-131).',
      },
      {
        id: 'PEPPOL-EN16931-R001',
        level: 'error',
        text: '[PEPPOL-EN16931-R001]-Business process MUST be provided.',
      },
    ],
  },
};

/** What the fake pipeline answers once the draft has passed our own checks (browser tests only). */
const FAKE: Readonly<Record<FakeOutcome, () => ValidationResult>> = {
  pass: () => ({ status: 'passed' }),
  reject: () => resultOfBuildError(FAKE_KOSIT_REJECTION),
  down: () => ({ status: 'unavailable' }),
};

/** At most this many pipeline runs at once: the demo server has 1 OCPU and 4 GB for everything. */
const MAX_CONCURRENT = 2;
let running = 0;

export async function validateDraft(
  demoId: unknown,
  input: unknown,
  fake?: FakeOutcome,
): Promise<ValidationResult> {
  return validateDraftFor(typeof demoId === 'string' ? demoCase(demoId) : undefined, input, fake);
}

/** "Prüfen" for a subject the server resolved (demo or upload); see `draftInvoiceFor`. */
export async function validateDraftFor(
  subject: ReviewSubject | undefined,
  input: unknown,
  fake?: FakeOutcome,
): Promise<ValidationResult> {
  const draft = draftInvoiceFor(subject, input);
  if (!draft.ok) return { status: 'incomplete' };

  // Our own checks first, on the same evaluation the screen shows, so the printed totals count too: a broken
  // printed sum must never get a "GEPRÜFT" (the pipeline itself only sees our computed totals).
  const errors = draft.evaluation.findings.filter((f) => f.severity === 'error');
  if (errors.length > 0) {
    return {
      status: 'rejected',
      ruleId: errors[0]?.ruleId ?? STAGE_LABEL.checks,
      findings: errors.map((f) => ({
        ruleId: f.ruleId,
        message: f.message,
        ...(f.target === undefined ? {} : { target: f.target }),
      })),
    };
  }

  // An invoice of a real company is about to be finalized: its dates must be fit for that (ADR-0017). The database
  // checks the order within the number range again at finalization; this is the early, readable answer.
  if (subject?.tenant) {
    const dates = checkFinalizeDates(draft.invoice, germanToday(), subject.tenant.lastIssueDate);
    if (dates.length > 0) {
      return {
        status: 'rejected',
        ruleId: dates[0]?.ruleId ?? STAGE_LABEL.checks,
        findings: dates.map((f) => ({ ruleId: f.ruleId, message: f.message, target: f.path })),
      };
    }
  }

  if (fake) return FAKE[fake]();
  if (running >= MAX_CONCURRENT) return { status: 'busy' };
  running += 1;
  try {
    // ZUGFeRD always; XRechnung too when this invoice of a real company is to be produced in it (chosen or required).
    const formats: ('zugferd' | 'xrechnung')[] = [REVIEW_FORMAT];
    if (
      subject?.tenant &&
      wantsXrechnung(
        xrechnungOffer({
          buyerReference: draft.invoice.buyerReference,
          buyerEmail: draft.invoice.buyer.email,
        }),
        input !== null &&
          typeof input === 'object' &&
          (input as { xrechnung?: unknown }).xrechnung === true,
      )
    ) {
      formats.push('xrechnung');
    }
    for (const format of formats) {
      const built = await buildEInvoice(draft.invoice, format, {
        services: localServices({ timeoutMs: 20_000 }),
        ...(subject?.master.contact ? { sellerContact: subject.master.contact } : {}),
      });
      if (!built.ok) return resultOfBuildError(built.error);
    }
    return { status: 'passed' };
  } catch {
    // A thrown error is a broken service or connection, never a verdict.
    return { status: 'unavailable' };
  } finally {
    running -= 1;
  }
}
