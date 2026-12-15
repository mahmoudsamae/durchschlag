import { type BuildError, buildEInvoice, localServices } from '@durchschlag/einvoice';

import type { FakeOutcome } from '../pipeline/mode';
import { targetOfFinding } from './model';
import { draftInvoice, REVIEW_FORMAT } from './server';

// "Prüfen": the real release pipeline of ADR-0009 for the current draft (core checks -> XML -> KoSIT -> Gotenberg
// -> Mustang), on the server. The result is a verdict for the stamp, never a fake one: if a service cannot be
// reached, the reviewer gets a calm message and no stamp at all.

export interface StampFinding {
  readonly ruleId: string;
  /** Our own checks speak German and English; KoSIT and Mustang report in their own words. */
  readonly message: { readonly de: string; readonly en: string } | string;
  /** Form path of the field that fixes it, when we know it. */
  readonly target?: string;
}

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
            .map((f) => ({ ruleId: f.id, message: f.text }))
        : [];
  return {
    status: 'rejected',
    ruleId: error.ruleIds[0] ?? STAGE_LABEL[error.stage],
    findings,
  };
}

/** What the fake pipeline answers once the draft has passed our own checks (browser tests only). */
const FAKE: Readonly<Record<FakeOutcome, ValidationResult>> = {
  pass: { status: 'passed' },
  reject: {
    status: 'rejected',
    ruleId: 'BR-CO-10',
    findings: [
      {
        ruleId: 'BR-CO-10',
        message:
          '[BR-CO-10]-Sum of Invoice line net amount (BT-106) = Σ Invoice line net amount (BT-131).',
      },
    ],
  },
  down: { status: 'unavailable' },
};

/** At most this many pipeline runs at once: the demo server has 1 OCPU and 4 GB for everything. */
const MAX_CONCURRENT = 2;
let running = 0;

export async function validateDraft(
  demoId: unknown,
  input: unknown,
  fake?: FakeOutcome,
): Promise<ValidationResult> {
  const draft = draftInvoice(demoId, input);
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

  if (fake) return FAKE[fake];
  if (running >= MAX_CONCURRENT) return { status: 'busy' };
  running += 1;
  try {
    const built = await buildEInvoice(draft.invoice, REVIEW_FORMAT, {
      services: localServices({ timeoutMs: 20_000 }),
    });
    return built.ok ? { status: 'passed' } : resultOfBuildError(built.error);
  } catch {
    // A thrown error is a broken service or connection, never a verdict.
    return { status: 'unavailable' };
  } finally {
    running -= 1;
  }
}
