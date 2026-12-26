import {
  checkFinalizeDates,
  germanToday,
  wantsXrechnung,
  xrechnungOffer,
  type InvoiceDraft,
  InvoiceDraftSchema,
  type ValidationFinding,
} from '@durchschlag/core';
import {
  confirmReview,
  createCorrection,
  createReissue,
  enqueueJob,
  FinalizeRefusedError,
  type FinalizeRefusal,
  finalizeInvoice,
  getInvoice,
  markSent,
  retryArtifacts,
  retryValidation,
  returnToReview,
  type Tx,
} from '@durchschlag/db';

import { invoiceLimit, type PlanLimit } from '../billing/limits';
import type { ReviewSubject } from '../review/demo';
import { parseReviewForm } from '../review/form-schema';
import { linkedCustomer } from './customer-commands';
import { draftInvoiceFor } from '../review/server';

// What a person can do with an invoice of a real company (ADR-0017), as functions of a transaction. The server
// actions (app/invoices/[id]/actions.ts) check the session and the role and call these; the database checks them
// again (row level security, the status guard, the functions of migrations 0010 to 0012). Every one is idempotent: a
// double click or a retry finds the work done and changes nothing.

/** Jobs: one validation per review round, one render per finalization (and per explicit retry). */
const VALIDATE_ATTEMPTS = 3;
const RENDER_ATTEMPTS = 5;

async function enqueueValidation(tx: Tx, id: string, key: string): Promise<void> {
  await enqueueJob(tx, {
    type: 'validate',
    dedupeKey: key,
    payload: { invoiceId: id },
    maxAttempts: VALIDATE_ATTEMPTS,
  });
}

async function enqueueRender(tx: Tx, id: string, key: string): Promise<void> {
  await enqueueJob(tx, {
    type: 'render_artifacts',
    dedupeKey: key,
    payload: { invoiceId: id },
    maxAttempts: RENDER_ATTEMPTS,
  });
}

/** How many jobs of a type the invoice had: the suffix that makes an explicit retry a new job, once per click. */
async function jobsOf(tx: Tx, type: string, id: string): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*) AS n FROM jobs WHERE type = $1 AND payload ->> 'invoiceId' = $2`,
    [type, id],
  );
  return Number(r.rows[0]?.n ?? 0);
}

// --- review -> reviewed -----------------------------------------------------------------------------------------

export type ConfirmResult =
  | { readonly status: 'confirmed'; readonly round: number }
  | { readonly status: 'invalid' }
  | { readonly status: 'rejected'; readonly findings: readonly ValidationFinding[] }
  | { readonly status: 'not_in_review' };

/** The draft of a validated form: the invoice without what the draft never carries (ADR-0007). */
function draftOf(form: unknown, subject: ReviewSubject) {
  const built = draftInvoiceFor(subject, form);
  if (!built.ok) return undefined;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- these four are exactly what a draft omits
  const { seller, payment, number, currency, ...rest } = built.invoice;
  const draft = InvoiceDraftSchema.safeParse(JSON.parse(JSON.stringify(rest)));
  return draft.success ? { draft: draft.data, built } : undefined;
}

/**
 * "Bestätigen": the human confirmed a review whose check passed. Our own checks run again on the server (the form is
 * untrusted), the draft and its totals are stored and the invoice moves in_review -> reviewed in one update, the
 * database stamps who and when, and the validation job is queued (once per round).
 */
export async function confirmReviewCommand(
  tx: Tx,
  subject: ReviewSubject,
  form: unknown,
): Promise<ConfirmResult> {
  const made = draftOf(form, subject);
  if (!made) return { status: 'invalid' };
  const { draft, built } = made;

  const findings: ValidationFinding[] = built.evaluation.findings
    .filter((f) => f.severity === 'error')
    .map((f) => ({
      ruleId: f.ruleId,
      stage: 'checks' as const,
      message: f.message,
      ...(f.target === undefined ? {} : { target: f.target }),
    }));
  for (const f of checkFinalizeDates(draft, germanToday(), subject.tenant?.lastIssueDate ?? null)) {
    findings.push({ ruleId: f.ruleId, stage: 'dates', message: f.message, target: f.path });
  }
  if (findings.length > 0) return { status: 'rejected', findings };

  const totals = built.evaluation.totals;
  if (!totals) return { status: 'invalid' };
  // The target format: ZUGFeRD always; XRechnung when it is required (Leitweg-ID) or offered and chosen.
  const requested = (form as { xrechnung?: unknown } | null)?.xrechnung === true;
  const withXrechnung = wantsXrechnung(
    xrechnungOffer({ buyerReference: draft.buyerReference, buyerEmail: draft.buyer.email }),
    requested,
  );
  // The link to the register comes from the form, so it is checked like everything else from the browser.
  const customerId = await linkedCustomer(
    tx,
    parseReviewForm(form)?.customerId ?? '',
    subject.tenant?.customerId,
  );
  if (customerId === undefined) return { status: 'invalid' };
  if (!(await confirmReview(tx, subject.id, draft, totals, withXrechnung, customerId)))
    return { status: 'not_in_review' };
  const invoice = await getInvoice(tx, subject.id);
  const round = invoice?.reviewRound ?? 1;
  await enqueueValidation(tx, subject.id, `validate:${subject.id}:${String(round)}`);
  return { status: 'confirmed', round };
}

/** After a rejection: `validation_failed` -> `in_review`, so the draft can be edited. */
export const reopenReviewCommand = (tx: Tx, id: string): Promise<boolean> => returnToReview(tx, id);

/** "Erneut prüfen": the validation could not run (services down): failed -> reviewed, a new validation job. */
export async function retryValidationCommand(tx: Tx, id: string): Promise<boolean> {
  const before = await jobsOf(tx, 'validate', id);
  if (!(await retryValidation(tx, id))) return false;
  await enqueueValidation(tx, id, `validate:${id}:retry${String(before)}`);
  return true;
}

// --- finalize ----------------------------------------------------------------------------------------------------

export type FinalizeResult =
  | { readonly status: 'finalized'; readonly number: string }
  | { readonly status: 'already'; readonly number: string }
  | { readonly status: 'refused'; readonly code: FinalizeRefusal }
  /** The plan has no invoice left this month (ADR-0019). Nothing changed. */
  | ({ readonly status: 'limit' } & PlanLimit)
  | { readonly status: 'not_validated' };

/**
 * "Festschreiben": takes the number (app.finalize_invoice: range lock, date order, seller snapshot, cancels the
 * original of a correction) and queues the render job in the SAME transaction: an invoice is never finalized without
 * its job. A second call finds it finalized and answers with the number it already has. The limit of the plan is
 * checked first, under a lock of the company, so parallel calls cannot pass it together.
 */
export async function finalizeCommand(tx: Tx, id: string): Promise<FinalizeResult> {
  const limit = await invoiceLimit(tx, id);
  if (limit) return { status: 'limit', ...limit };
  try {
    const number = await finalizeInvoice(tx, id);
    if (number === null) {
      const invoice = await getInvoice(tx, id);
      return invoice?.invoiceNumber
        ? { status: 'already', number: invoice.invoiceNumber }
        : { status: 'not_validated' };
    }
    await enqueueRender(tx, id, `render:${id}`);
    return { status: 'finalized', number };
  } catch (error) {
    if (error instanceof FinalizeRefusedError) return { status: 'refused', code: error.code };
    throw error;
  }
}

/** "Erneut erzeugen": the files could not be made (failed -> pending) and a new render job. Never a new number. */
export async function retryArtifactsCommand(tx: Tx, id: string): Promise<boolean> {
  const before = await jobsOf(tx, 'render_artifacts', id);
  if (!(await retryArtifacts(tx, id))) return false;
  await enqueueRender(tx, id, `render:${id}:retry${String(before)}`);
  return true;
}

export const markSentCommand = (tx: Tx, id: string): Promise<boolean> => markSent(tx, id);

// --- Storno -----------------------------------------------------------------------------------------------------

/** "Stornieren": the correction draft (381) of a finalized or sent invoice, with a required reason. Returns its id. */
export const stornoCommand = (tx: Tx, original: string, reason: string): Promise<string> =>
  createCorrection(tx, original, reason);

/** "Korrigierte Rechnung erstellen": a copy of a cancelled invoice as a new draft. Returns its id. */
export const reissueCommand = (tx: Tx, original: string): Promise<string> =>
  createReissue(tx, original);

export type { InvoiceDraft };
