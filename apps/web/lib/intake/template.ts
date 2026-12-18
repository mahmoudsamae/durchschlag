import { ENGINE_VERSION, extractDeterministic, learnTemplate } from '@durchschlag/ai';
import { type ExtractionResult, ExtractionResultSchema, type Invoice } from '@durchschlag/core';
import { getInvoice, latestExtraction, saveTemplate } from '@durchschlag/db';

import type { ReviewSubject } from '../review/demo';
import { draftInvoiceFor } from '../review/server';
import { intakeDeps } from './server';
import type { IntakeDeps } from './service';

// "Als Vorlage merken" (ADR-0014): after a person confirmed a review, the layout of the uploaded document is
// remembered for this tenant. Never automatic. What is stored is where the confirmed values are printed (labels,
// column headers), never the values: packages/ai learns the locators, validates them (no digits in a label) and
// db saves them under the layout fingerprint, tenant scoped by row level security.

export type RememberResult =
  { readonly status: 'saved' } | { readonly status: 'nothing' | 'unavailable' | 'incomplete' };

/** The confirmed invoice as values only (confidence 1): the input of template learning, never stored as such. */
export function confirmedExtraction(invoice: Invoice): ExtractionResult {
  const field = (value: string | undefined) => (value ? { value, confidence: 1 } : undefined);
  const prune = <T extends object>(o: T) =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
  return ExtractionResultSchema.parse(
    prune({
      documentType: field(invoice.documentType),
      issueDate: field(invoice.issueDate),
      dueDate: field(invoice.dueDate),
      deliveryDate: field(invoice.delivery?.date),
      buyerReference: field(invoice.buyerReference),
      buyer: prune({
        name: field(invoice.buyer.name),
        street: field(invoice.buyer.address.street),
        postalCode: field(invoice.buyer.address.postalCode),
        city: field(invoice.buyer.address.city),
        country: field(invoice.buyer.address.country),
        vatId: field(invoice.buyer.vatId),
        email: field(invoice.buyer.email),
      }),
      lines: invoice.lines.map((l) =>
        prune({
          name: field(l.name),
          quantity: field(l.quantity),
          unitCode: field(l.unitCode),
          unitPrice: field(l.unitPrice),
          vatRate: field(l.vat.rate),
        }),
      ),
    }),
  );
}

export async function rememberTemplateFor(
  subject: ReviewSubject | undefined,
  form: unknown,
  /** The transaction of the caller's tenant; the demo tenant when omitted. */
  withTenant: IntakeDeps['withTenant'] = (fn) => intakeDeps().withTenant(fn),
): Promise<RememberResult> {
  if (!subject?.upload || !subject.provenance?.canRemember) return { status: 'unavailable' };
  const draft = draftInvoiceFor(subject, form);
  if (!draft.ok) return { status: 'incomplete' };
  const confirmed = confirmedExtraction(draft.invoice);

  return withTenant(async (tx) => {
    const invoice = await getInvoice(tx, subject.id);
    if (!invoice?.sourceDocumentId) return { status: 'unavailable' } as const;
    const extraction = await latestExtraction(tx, invoice.sourceDocumentId);
    const model = extraction?.textModel;
    const fingerprint = extraction?.provenance.fingerprint;
    if (!model || !fingerprint) return { status: 'unavailable' } as const;
    const mapping = learnTemplate(model, confirmed, extractDeterministic(model).locale);
    if (!mapping) return { status: 'nothing' } as const;
    await saveTemplate(tx, { fingerprint, mapping, engineVersion: ENGINE_VERSION });
    return { status: 'saved' } as const;
  });
}
