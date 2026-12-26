import {
  buildInvoice,
  computeTotals,
  type ExtractionResult,
  ExtractionResultSchema,
  formatCents,
  type InvoiceDraft,
} from '@durchschlag/core';
import {
  findCustomerMatch,
  getCustomer,
  getInvoice,
  getMasterData,
  type InvoiceRecord,
  latestExtraction,
  readDocument,
  type Tx,
} from '@durchschlag/db';

import type { Member } from '../auth/context';
import { documentUrl } from './urls';
import { toChoice } from '../review/customer';
import type { Regime, ReviewSubject } from '../review/demo';

// The review subject of an invoice of a real company (ADR-0017): what the review screen opens for
// /invoices/<id>/review. Resolved on the server from the session's tenant; the browser sends an invoice id and a form
// and nothing else. Seller and payment come from the tenant's master data (ADR-0001), the original PDF is a signed URL.

/** An invoice can be reviewed while it is in review. (`validation_failed` returns to review first, by a button.) */
export const REVIEWABLE = new Set(['in_review']);

/** A saved draft as the extraction shape the review form is filled from (every value a person confirmed: 1.0). */
export function extractionFromDraft(draft: InvoiceDraft): ExtractionResult {
  const field = (value: string | undefined) => (value ? { value, confidence: 1 } : undefined);
  const prune = <T extends object>(o: T) =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
  const adjustment = (a: InvoiceDraft['allowances'][number]) =>
    prune({
      reason: field(a.reason),
      amount: field(formatCents(a.amount)),
      vatRate: field(a.vat.rate),
    });
  return ExtractionResultSchema.parse(
    prune({
      documentType: field(draft.documentType),
      issueDate: field(draft.issueDate),
      dueDate: field(draft.dueDate),
      deliveryDate: field(draft.delivery?.date),
      buyerReference: field(draft.buyerReference),
      note: field(draft.note),
      buyer: prune({
        name: field(draft.buyer.name),
        street: field(draft.buyer.address.street),
        postalCode: field(draft.buyer.address.postalCode),
        city: field(draft.buyer.address.city),
        country: field(draft.buyer.address.country),
        vatId: field(draft.buyer.vatId),
        email: field(draft.buyer.email),
      }),
      lines: draft.lines.map((l) =>
        prune({
          name: field(l.name),
          quantity: field(l.quantity),
          unitCode: field(l.unitCode),
          unitPrice: field(l.unitPrice),
          vatRate: field(l.vat.rate),
        }),
      ),
      allowances: draft.allowances.map(adjustment),
      charges: draft.charges.map(adjustment),
    }),
  );
}

/** How code decides the VAT category of a copied draft: from the categories it already carries. */
export function regimeOfDraft(draft: InvoiceDraft): Regime {
  const categories = new Set([
    ...draft.lines.map((l) => l.vat.category),
    ...draft.allowances.map((a) => a.vat.category),
    ...draft.charges.map((c) => c.vat.category),
  ]);
  if (categories.has('AE')) return 'reverse-charge';
  if (categories.has('E')) return 'kleinunternehmer';
  return 'standard';
}

const EMPTY_PRINTED = {
  lineTotal: null,
  taxExclusive: null,
  taxTotal: null,
  taxInclusive: null,
  payable: null,
} as const;

/** The latest issue date finalized in the range of this document type and year, or null. */
async function lastIssueDate(tx: Tx, kind: '380' | '381', year: number): Promise<string | null> {
  const r = await tx.query<{ d: string | null }>(
    `SELECT last_issue_date::text AS d FROM invoice_counters WHERE kind = $1 AND year = $2`,
    [kind, year],
  );
  return r.rows[0]?.d ?? null;
}

export interface TenantSubject {
  readonly subject: ReviewSubject;
  readonly invoice: InvoiceRecord;
}

/** The subject of an invoice in review, or undefined (not found in this tenant, not in review, no master data). */
export async function tenantSubject(
  member: Member,
  tx: Tx,
  id: string,
): Promise<TenantSubject | undefined> {
  const invoice = await getInvoice(tx, id);
  if (!invoice || !REVIEWABLE.has(invoice.status)) return undefined;
  // Seller and payment come from the tenant's own master data, never from the document or the request.
  const master = await getMasterData(tx);
  if (!master) return undefined;

  // Where the invoice stands in its number range: the year of the date it will carry decides the range and year.
  const issue = invoice.draft?.issueDate ?? invoice.extraction?.issueDate?.value;
  const year = Number((issue ?? '').slice(0, 4)) || new Date().getUTCFullYear();
  const last = await lastIssueDate(tx, invoice.documentType, year);

  const correctionOf =
    invoice.correctsInvoiceId && invoice.correctionReason
      ? await getInvoice(tx, invoice.correctsInvoiceId).then((o) =>
          o?.invoiceNumber
            ? { number: o.invoiceNumber, reason: invoice.correctionReason ?? '' }
            : undefined,
        )
      : undefined;
  // The register (ADR-0020): the linked customer, or one the buyer points at. A suggestion is only shown.
  const linked = invoice.customerId ? await getCustomer(tx, invoice.customerId) : null;
  const buyer = invoice.draft?.buyer;
  const read = invoice.extraction?.buyer;
  const suggestion = linked
    ? null
    : await findCustomerMatch(tx, {
        name: buyer?.name ?? read?.name?.value ?? '',
        postalCode: buyer?.address.postalCode ?? read?.postalCode?.value ?? '',
        vatId: buyer?.vatId ?? read?.vatId?.value ?? '',
      });
  const tenant = {
    ...(linked ? { customerId: linked.id, linked: toChoice(linked) } : {}),
    ...(suggestion ? { suggestion: toChoice(suggestion) } : {}),
    lastIssueDate: last,
    withXrechnung: invoice.withXrechnung,
    ...(correctionOf ? { correctionOf } : {}),
  };

  // A saved draft (a correction, a copy, a draft that was opened again) wins over what extraction found.
  if (invoice.draft) {
    const totals = computeTotals(buildInvoice(invoice.draft, master));
    return {
      invoice,
      subject: {
        id: invoice.id,
        regime: regimeOfDraft(invoice.draft),
        pdf: '',
        master,
        exemptions: invoice.draft.exemptions,
        printed: {
          lineTotal: formatCents(totals.lineTotal),
          taxExclusive: formatCents(totals.taxExclusive),
          taxTotal: formatCents(totals.taxTotal),
          taxInclusive: formatCents(totals.taxInclusive),
          payable: formatCents(totals.payable),
        },
        extraction: extractionFromDraft(invoice.draft),
        tenant,
        carry: {
          ...(invoice.draft.precedingInvoice
            ? { precedingInvoice: invoice.draft.precedingInvoice }
            : {}),
          ...(invoice.draft.note ? { note: invoice.draft.note } : {}),
          ...(invoice.draft.period ? { period: invoice.draft.period } : {}),
          ...(invoice.draft.paymentTerms ? { paymentTerms: invoice.draft.paymentTerms } : {}),
          ...(invoice.draft.skonto ? { skonto: invoice.draft.skonto } : {}),
        },
      },
    };
  }

  if (!invoice.sourceDocumentId) return undefined;
  const document = await readDocument(tx, invoice.sourceDocumentId);
  if (!document) return undefined;
  const extraction = await latestExtraction(tx, document.id, { withTextModel: false });
  const provenance = extraction?.provenance;
  return {
    invoice,
    subject: {
      id: invoice.id,
      regime: 'standard',
      pdf: documentUrl(member.tenantId, document.id),
      master,
      exemptions: [],
      printed: provenance?.printed ?? EMPTY_PRINTED,
      extraction: invoice.extraction ?? ExtractionResultSchema.parse({ lines: [] }),
      upload: { displayName: document.displayName },
      tenant,
      ...(provenance
        ? {
            provenance: {
              tier: provenance.tier,
              fields: Object.fromEntries(
                Object.entries(provenance.fields).map(([path, f]) => [path, f.source]),
              ),
              canRemember: provenance.fingerprint !== null,
              ...(provenance.skontoHint ? { skontoHint: provenance.skontoHint } : {}),
              selfBillingTitle:
                provenance.fields['documentType']?.reasons.includes('self_billing_title') === true,
            },
          }
        : {}),
    },
  };
}
