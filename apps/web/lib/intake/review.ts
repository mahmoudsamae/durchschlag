import { ExtractionResultSchema, TenantMasterDataSchema } from '@durchschlag/core';
import { getInvoice, readDocument } from '@durchschlag/db';

import { demoCase, type ReviewSubject } from '../review/demo';
import { uploadsEnabled } from './config';
import { intakeDeps, requestTenant } from './server';

// Resolves what the review screen opens, on the server: a demo slug, or the invoice id of an upload of the request's
// tenant (ADR-0013). For an upload the PDF is a short-lived signed URL, the extraction is what the invoice stores
// (empty until AI extraction arrives in session 6) and seller and payment come from the tenant's master data.

/**
 * Master data of the demo tenant (fictitious). Tenant master data has no table yet; until it has (session 7),
 * this constant is the demo tenant's seller identity and the only source of its IBAN.
 */
export const DEMO_TENANT_MASTER = TenantMasterDataSchema.parse({
  seller: {
    name: 'Demo-Mandant Muster GmbH',
    address: {
      street: 'Beispielallee 7',
      postalCode: '93047',
      city: 'Regensburg',
      country: 'DE',
    },
    vatId: 'DE123456788',
    email: 'rechnung@demo-mandant.example',
  },
  payment: {
    meansCode: '58',
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX',
  },
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** States in which an uploaded invoice can be opened for review. */
const REVIEWABLE = new Set(['in_review', 'validation_failed']);

export async function resolveReviewSubject(id: unknown): Promise<ReviewSubject | undefined> {
  if (typeof id !== 'string') return undefined;
  const demo = demoCase(id);
  if (demo) return demo;
  if (!UUID.test(id) || !uploadsEnabled(process.env)) return undefined;

  const deps = intakeDeps();
  const found = await deps.withTenant(async (tx) => {
    const invoice = await getInvoice(tx, id);
    if (!invoice?.sourceDocumentId || !REVIEWABLE.has(invoice.status)) return null;
    const document = await readDocument(tx, invoice.sourceDocumentId);
    return document ? { invoice, document } : null;
  });
  if (!found) return undefined;
  const { invoice, document } = found;
  return {
    id: invoice.id,
    regime: 'standard',
    pdf: deps.storage.signedUrl({ tenantId: requestTenant().tenantId, documentId: document.id }),
    master: DEMO_TENANT_MASTER,
    exemptions: [],
    printed: {
      lineTotal: null,
      taxExclusive: null,
      taxTotal: null,
      taxInclusive: null,
      payable: null,
    },
    extraction: invoice.extraction ?? ExtractionResultSchema.parse({ lines: [] }),
    upload: { displayName: document.displayName },
  };
}
