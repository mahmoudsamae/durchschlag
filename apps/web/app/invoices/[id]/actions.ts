'use server';

import type { Action } from '@durchschlag/core';
import { getArtifact, type Tx } from '@durchschlag/db';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';

import { authorize, inTenant, type Member } from '../../../lib/auth/context';
import {
  type ConfirmResult,
  confirmReviewCommand,
  finalizeCommand,
  type FinalizeResult,
  markSentCommand,
  reissueCommand,
  reopenReviewCommand,
  retryArtifactsCommand,
  retryValidationCommand,
  stornoCommand,
} from '../../../lib/invoices/commands';
import {
  saveBuyerCommand,
  type SaveBuyerResult,
  searchCustomersCommand,
} from '../../../lib/invoices/customer-commands';
import { tenantSubject } from '../../../lib/invoices/subject';
import type { CustomerChoice } from '../../../lib/review/customer';
import { artifactUrl } from '../../../lib/invoices/urls';
import { rememberTemplateFor, type RememberResult } from '../../../lib/intake/template';
import {
  assertPipelineConfig,
  FAKE_PIPELINE_COOKIE,
  FAKE_PIPELINE_ENV,
  fakeOutcome,
} from '../../../lib/pipeline/mode';
import { draftXmlFor, type DraftXmlResult } from '../../../lib/review/server';
import { validateDraftFor, type ValidationResult } from '../../../lib/review/validate';

// Server actions of an invoice of a real company (ADR-0017). Each one resolves the member from the session first
// (the tenant is never a parameter), checks the role with the matrix of packages/core, and works on an id that must
// belong to that tenant: row level security shows nothing else. Everything a browser sends is untrusted.

export type Denied = { readonly status: 'forbidden' } | { readonly status: 'not_found' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The member who may do `action`, or the reason they may not. A malformed id is "not found". */
async function member(id: string, action: Action): Promise<Member | Denied> {
  const result = await authorize(action);
  if (!result.ok) return { status: 'forbidden' };
  return UUID.test(id) ? result.member : { status: 'not_found' };
}
const denied = (m: Member | Denied): m is Denied => 'status' in m;

// --- the review screen ------------------------------------------------------------------------------------------

/** The EN 16931 XML of the current draft, for the X-ray. Local only: no service is called. */
export async function xrayXmlAction(id: string, form: unknown): Promise<DraftXmlResult | Denied> {
  const m = await member(id, 'invoice.write');
  if (denied(m)) return m;
  const found = await inTenant(m, (tx) => tenantSubject(m, tx, id));
  return draftXmlFor(found?.subject, form);
}

/** "Prüfen": the real pipeline (or, in browser tests only, the fake one; see lib/pipeline/mode.ts). */
export async function checkDraftAction(
  id: string,
  form: unknown,
): Promise<ValidationResult | Denied> {
  const m = await member(id, 'invoice.write');
  if (denied(m)) return m;
  assertPipelineConfig(process.env);
  const cookie =
    process.env[FAKE_PIPELINE_ENV] === '1'
      ? (await cookies()).get(FAKE_PIPELINE_COOKIE)?.value
      : undefined;
  const found = await inTenant(m, (tx) => tenantSubject(m, tx, id));
  return validateDraftFor(found?.subject, form, fakeOutcome(process.env, cookie));
}

/** "Als Vorlage merken" (ADR-0014): the layout of the confirmed upload, for this company only. */
export async function rememberTemplateAction(
  id: string,
  form: unknown,
): Promise<RememberResult | Denied> {
  const m = await member(id, 'invoice.write');
  if (denied(m)) return m;
  const found = await inTenant(m, (tx) => tenantSubject(m, tx, id));
  return rememberTemplateFor(found?.subject, form, (fn) => inTenant(m, fn));
}

/** "Bestätigen": the review is confirmed; the invoice moves to `reviewed` and the validation job is queued. */
export async function confirmReviewAction(
  id: string,
  form: unknown,
): Promise<ConfirmResult | Denied> {
  const m = await member(id, 'invoice.write');
  if (denied(m)) return m;
  const result = await inTenant(m, async (tx) => {
    const found = await tenantSubject(m, tx, id);
    return found
      ? confirmReviewCommand(tx, found.subject, form)
      : ({ status: 'not_in_review' } as const);
  });
  revalidatePath(`/invoices/${id}`);
  return result;
}

// --- the customer register in the review (ADR-0020) --------------------------------------------------------------

/** The company's active customers matching a name, for the picker. */
export async function searchCustomersAction(
  query: string,
): Promise<readonly CustomerChoice[] | Denied> {
  const result = await authorize('customer.read');
  if (!result.ok) return { status: 'forbidden' };
  return inTenant(result.member, (tx) => searchCustomersCommand(tx, query));
}

/** "Als Kunde speichern": the reviewed buyer of an invoice in review. */
export async function saveBuyerAction(
  id: string,
  form: unknown,
): Promise<SaveBuyerResult | Denied> {
  const m = await member(id, 'customer.write');
  if (denied(m)) return m;
  const result = await inTenant(m, async (tx) =>
    (await tenantSubject(m, tx, id))
      ? saveBuyerCommand(tx, form)
      : ({ status: 'not_found' } as const),
  );
  revalidatePath('/customers');
  return result;
}

// --- the invoice page -------------------------------------------------------------------------------------------

/** Runs one command and refreshes the page. `ok` false = nothing changed (a double click, or someone else was first). */
async function simple(
  id: string,
  action: Action,
  command: (tx: Tx) => Promise<boolean>,
): Promise<{ readonly status: 'ok' | 'unchanged' } | Denied> {
  const m = await member(id, action);
  if (denied(m)) return m;
  const changed = await inTenant(m, command);
  revalidatePath(`/invoices/${id}`);
  return { status: changed ? 'ok' : 'unchanged' };
}

/** After "Validierung fehlgeschlagen": back to review, to fix the draft. */
export async function reopenReviewAction(id: string) {
  return simple(id, 'invoice.write', (tx) => reopenReviewCommand(tx, id));
}

/** "Erneut prüfen" after the validation could not run. */
export async function retryValidationAction(id: string) {
  return simple(id, 'invoice.write', (tx) => retryValidationCommand(tx, id));
}

/** "Erneut erzeugen" after the files could not be made. The number is never touched. */
export async function retryArtifactsAction(id: string) {
  return simple(id, 'invoice.write', (tx) => retryArtifactsCommand(tx, id));
}

/** "Als versendet markieren": by hand; nothing is sent (ADR-0017). */
export async function markSentAction(id: string) {
  return simple(id, 'invoice.write', (tx) => markSentCommand(tx, id));
}

/**
 * "Festschreiben". Irreversible: the number is taken, the seller is frozen into the invoice and the files are
 * rendered. Owner or member; no step-up (it is not a payment detail, ADR-0016). Idempotent.
 */
export async function finalizeAction(id: string): Promise<FinalizeResult | Denied> {
  const m = await member(id, 'invoice.write');
  if (denied(m)) return m;
  const result = await inTenant(m, (tx) => finalizeCommand(tx, id));
  revalidatePath(`/invoices/${id}`);
  return result;
}

/** "Stornieren": creates the correction draft (381) of a finalized or sent invoice. */
export async function stornoAction(
  id: string,
  reason: string,
): Promise<
  { readonly status: 'ok'; readonly id: string } | { readonly status: 'invalid' } | Denied
> {
  const m = await member(id, 'invoice.write');
  if (denied(m)) return m;
  const text = typeof reason === 'string' ? reason.trim() : '';
  // eslint-disable-next-line no-control-regex -- control characters are refused, as the database does
  if (text.length < 1 || text.length > 500 || /[\u0000-\u001f\u007f]/.test(text)) {
    return { status: 'invalid' };
  }
  try {
    const created = await inTenant(m, (tx) => stornoCommand(tx, id, text));
    revalidatePath(`/invoices/${id}`);
    return { status: 'ok', id: created };
  } catch {
    // Not finalized, already cancelled, or not a 380: the database said no; nothing was created.
    return { status: 'invalid' };
  }
}

/** "Korrigierte Rechnung erstellen": a copy of a cancelled invoice as a new draft. */
export async function reissueAction(
  id: string,
): Promise<
  { readonly status: 'ok'; readonly id: string } | { readonly status: 'invalid' } | Denied
> {
  const m = await member(id, 'invoice.write');
  if (denied(m)) return m;
  try {
    const created = await inTenant(m, (tx) => reissueCommand(tx, id));
    revalidatePath(`/invoices/${id}`);
    return { status: 'ok', id: created };
  } catch {
    return { status: 'invalid' };
  }
}

/**
 * A fresh signed URL for one final file, made when the person clicks (valid 5 minutes, ADR-0013). The page never
 * holds a link. Every role that may export may ask; the route checks again and writes the download to the audit log.
 */
export async function downloadUrlAction(
  artifactId: string,
): Promise<{ readonly status: 'ok'; readonly url: string } | Denied> {
  const m = await member(artifactId, 'invoice.export');
  if (denied(m)) return m;
  const artifact = await inTenant(m, (tx) => getArtifact(tx, artifactId));
  if (!artifact) return { status: 'not_found' };
  return { status: 'ok', url: artifactUrl(m.tenantId, artifact.id) };
}
