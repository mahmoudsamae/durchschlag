import {
  buildInvoice,
  checkFinalizeDates,
  germanToday,
  TenantMasterDataSchema,
  type ValidationFinding,
} from '@durchschlag/core';
import {
  demoSandbox,
  getInvoice,
  readMasterForValidation,
  recordValidation,
  settleValidation,
} from '@durchschlag/db';
import { EINVOICE_FORMATS, type EInvoiceFormat } from '@durchschlag/einvoice';

import { JobError, type JobHandler } from './handlers.js';
import { findingsOf, type InvoiceJobDeps, isUnavailable, uniqueFindings } from './invoice-build.js';

// Job `validate` (ADR-0017): the confirmed draft is built exactly like the final invoice, except for the number, and
// every release check runs on it, for the formats that finalization will produce (ZUGFeRD PDF/A-3 always, XRechnung XML when chosen):
// core checks, XML, KoSIT, Gotenberg, Mustang. The verdict is stored and the invoice moves on: `validated` or
// `validation_failed` (the findings are shown in plain German; the reviewer fixes the draft and confirms again).
//
// Idempotent: it only acts on an invoice that is still `reviewed`, and the verdict of a round is stored once.
// When the services cannot be reached the job retries; on its last attempt the invoice goes to `failed` (origin
// `reviewed`), which the screen shows as "Prüfung nicht möglich" with a retry button. Unreachable is never a verdict.

export const VALIDATE_MAX_ATTEMPTS = 3;
/** The placeholder number of a draft: it is never an invoice number (ADR-0005). */
export const DRAFT_NUMBER = 'ENTWURF';

export interface ValidateDeps extends InvoiceJobDeps {
  /** The current time; a parameter for tests. */
  readonly now?: () => number;
}

export function createValidateHandler(deps: ValidateDeps): JobHandler {
  return async (context) => {
    const invoiceId = context.payload['invoiceId'];
    if (invoiceId === undefined) throw new JobError('no_invoice_id', false);

    const loaded = await context.withJob(async (tx) => ({
      invoice: await getInvoice(tx, invoiceId),
      master: await readMasterForValidation(tx),
      demo: (await demoSandbox(tx)) !== null,
    }));
    const { invoice, master } = loaded;
    // Gone, or already settled by an earlier attempt: nothing to do (idempotent).
    if (!invoice || invoice.status !== 'reviewed' || !invoice.draft) return;
    const round = invoice.reviewRound;

    if (!master) {
      await settle(round, 'rejected', [{ ruleId: 'MASTER-DATA', stage: 'checks' }], null);
      return;
    }
    const parsed = TenantMasterDataSchema.safeParse(master.master);
    if (!parsed.success) {
      await settle(
        round,
        'rejected',
        [{ ruleId: 'MASTER-DATA', stage: 'checks' }],
        master.updatedAt,
      );
      return;
    }

    const findings: ValidationFinding[] = [];
    // Date checks first: cheap, and they need no service. (The order within the number range is checked again by the
    // database at finalization, which is the authority.)
    for (const f of checkFinalizeDates(invoice.draft, germanToday(deps.now?.()), null)) {
      findings.push({ ruleId: f.ruleId, stage: 'dates', message: f.message, target: f.path });
    }

    if (findings.length === 0) {
      const full = { ...buildInvoice(invoice.draft, parsed.data), number: DRAFT_NUMBER };
      let unavailable = false;
      // Only the formats chosen for this invoice: ZUGFeRD always, XRechnung when it was chosen or required.
      const formats: readonly EInvoiceFormat[] = EINVOICE_FORMATS.filter(
        (f) => f === 'zugferd' || invoice.withXrechnung,
      );
      for (const format of formats) {
        const built = await deps.build(full, format, {
          services: deps.services,
          demo: loaded.demo,
          ...(parsed.data.contact ? { sellerContact: parsed.data.contact } : {}),
        });
        if (built.ok) continue;
        if (isUnavailable(built.error)) {
          unavailable = true;
          break;
        }
        findings.push(...findingsOf(built.error));
      }
      if (unavailable) {
        if (context.attempt < VALIDATE_MAX_ATTEMPTS) throw new JobError('services_unavailable');
        // Out of attempts: the invoice says so instead of waiting forever.
        await context.withJob((tx) => settleValidation(tx, invoiceId, 'failed'));
        return;
      }
    }

    await settle(
      round,
      findings.length === 0 ? 'passed' : 'rejected',
      uniqueFindings(findings),
      master.updatedAt,
    );

    async function settle(
      forRound: number,
      outcome: 'passed' | 'rejected',
      list: readonly ValidationFinding[],
      masterUpdatedAt: string | null,
    ): Promise<void> {
      await context.withJob(async (tx) => {
        // The master data row may not exist (rejected for that reason): the verdict then carries the epoch.
        await recordValidation(tx, {
          invoiceId: invoiceId as string,
          round: forRound,
          outcome,
          findings: list,
          masterUpdatedAt: masterUpdatedAt ?? '1970-01-01T00:00:00Z',
        });
        await settleValidation(
          tx,
          invoiceId as string,
          outcome === 'passed' ? 'validated' : 'validation_failed',
        );
      });
    }
  };
}
