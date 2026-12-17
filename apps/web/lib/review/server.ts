import type { Invoice } from '@durchschlag/core';
import { generateXml } from '@durchschlag/einvoice';

import { demoCase, type ReviewSubject } from './demo';
import { parseReviewForm } from './form-schema';
import { type Evaluation, evaluate } from './model';

// Server side of the review screen (imported by the server actions only; @durchschlag/einvoice is Node code).
// The browser sends the form; the server rebuilds the invoice from it with the same pure `evaluate` and the demo's
// own master data, so seller, payment and IBAN never come from the request (ADR-0001).

/** The format of the X-ray and of "Prüfen": ZUGFeRD in the EN 16931 profile (GuidelineID urn:cen.eu:en16931:2017). */
export const REVIEW_FORMAT = 'zugferd';

/**
 * Drafts have no number: it is assigned at finalization (ADR-0005), and the e-invoice mapping refuses an invoice
 * without BT-1. The demo shows and checks the draft under this placeholder; the UI says so.
 */
export const DRAFT_NUMBER = 'ENTWURF';

export type DraftInvoice =
  | {
      readonly ok: true;
      readonly demo: ReviewSubject;
      readonly invoice: Invoice;
      /** The same evaluation the screen shows: findings include the printed-total checks. */
      readonly evaluation: Evaluation;
    }
  | { readonly ok: false; readonly reason: 'unknown-demo' | 'invalid' | 'incomplete' };

/** Untrusted request -> the draft invoice with its placeholder number. Demos only; uploads: `draftInvoiceFor`. */
export function draftInvoice(demoId: unknown, input: unknown): DraftInvoice {
  return draftInvoiceFor(typeof demoId === 'string' ? demoCase(demoId) : undefined, input);
}

/**
 * The same for a subject the SERVER resolved (a demo or an upload, lib/intake/review.ts). Never pass an object
 * from the request here: the subject carries the master data, and that must not come from the browser.
 */
export function draftInvoiceFor(demo: ReviewSubject | undefined, input: unknown): DraftInvoice {
  if (!demo) return { ok: false, reason: 'unknown-demo' };
  const form = parseReviewForm(input);
  if (!form) return { ok: false, reason: 'invalid' };
  const evaluation = evaluate(form, demo);
  if (!evaluation.invoice) return { ok: false, reason: 'incomplete' };
  return { ok: true, demo, invoice: { ...evaluation.invoice, number: DRAFT_NUMBER }, evaluation };
}

export type DraftXmlResult =
  | { readonly ok: true; readonly xml: string }
  | { readonly ok: false; readonly reason: 'unknown-demo' | 'invalid' | 'incomplete' | 'xml' };

/** The EN 16931 XML of the current draft, for the X-ray. Local only: no service is called. */
export async function draftXml(demoId: unknown, input: unknown): Promise<DraftXmlResult> {
  return draftXmlFor(typeof demoId === 'string' ? demoCase(demoId) : undefined, input);
}

export async function draftXmlFor(
  demo: ReviewSubject | undefined,
  input: unknown,
): Promise<DraftXmlResult> {
  const draft = draftInvoiceFor(demo, input);
  if (!draft.ok) return draft;
  const xml = await generateXml(draft.invoice, REVIEW_FORMAT);
  return xml.ok ? { ok: true, xml: xml.value } : { ok: false, reason: 'xml' };
}
