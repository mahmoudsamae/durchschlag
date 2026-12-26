import { ExtractionResultSchema } from '@durchschlag/core';
import {
  DEMO_MASTER_DATA,
  getInvoice,
  getMasterData,
  latestExtraction,
  readDocument,
} from '@durchschlag/db';

import { demoCase, type ReviewSubject } from '../review/demo';
import { uploadsEnabled } from './config';
import { intakeDeps, requestTenant } from './server';

// Resolves what the review screen opens, on the server: a demo slug, or the invoice id of an upload of the request's
// tenant (ADR-0013). For an upload the PDF is a short-lived signed URL, the extraction is what the invoice stores
// (filled by deterministic extraction, ADR-0014; empty when nothing could be read), its provenance and printed
// totals come from the latest extraction row, and seller and payment come from the tenant's master data.

/**
 * Master data of the demo tenant (fictitious). It lives in the database like every tenant's (`tenant_master_data`,
 * written by `db:seed:demo`); this export is the same object for tests that need the values without a database.
 */
export const DEMO_TENANT_MASTER = DEMO_MASTER_DATA;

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
    if (!document) return null;
    const extraction = await latestExtraction(tx, document.id, { withTextModel: false });
    // Seller and payment come from the tenant's own master data, never from the document or the request. Without
    // them there is nothing to review against.
    const master = await getMasterData(tx);
    return master ? { invoice, document, extraction, master } : null;
  });
  if (!found) return undefined;
  const { invoice, document, extraction, master } = found;
  const provenance = extraction?.provenance;
  return {
    id: invoice.id,
    regime: 'standard',
    pdf: deps.storage.signedUrl({ tenantId: requestTenant().tenantId, documentId: document.id }),
    master,
    exemptions: [],
    printed: provenance?.printed ?? {
      lineTotal: null,
      taxExclusive: null,
      taxTotal: null,
      taxInclusive: null,
      payable: null,
    },
    extraction: invoice.extraction ?? ExtractionResultSchema.parse({ lines: [] }),
    upload: { displayName: document.displayName },
    ...(provenance
      ? {
          provenance: {
            tier: provenance.tier,
            fields: Object.fromEntries(
              Object.entries(provenance.fields).map(([path, f]) => [path, f.source]),
            ),
            canRemember: provenance.fingerprint !== null,
            ...(provenance.skontoHint ? { skontoHint: provenance.skontoHint } : {}),
          },
        }
      : {}),
  };
}
