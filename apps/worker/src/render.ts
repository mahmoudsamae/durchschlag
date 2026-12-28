import { buildInvoice } from '@durchschlag/core';
import {
  demoSandbox,
  getInvoice,
  insertArtifact,
  type InvoiceRecord,
  setArtifactsStatus,
} from '@durchschlag/db';
import type { EInvoiceFormat } from '@durchschlag/einvoice';
import { artifactKey, type FileStore } from '@durchschlag/storage';

import { JobError, type JobHandler } from './handlers.js';
import { type InvoiceJobDeps, isUnavailable } from './invoice-build.js';
import { DRAFT_NUMBER } from './validate.js';

// Job `render_artifacts` (ADR-0017): after the finalizing transaction committed, the final ZUGFeRD PDF/A-3 and, when it was
// chosen, the XRechnung XML (CII) are built with the REAL number, validated again (KoSIT; Gotenberg and Mustang for the PDF), stored
// write-once under the hash of their bytes, and recorded. `artifacts_status` goes pending -> ready, or -> failed when
// the job gives up. The invoice keeps its number whatever happens here: no gap, no second number.
//
// The seller is the SNAPSHOT that app.finalize_invoice copied into the invoice. This handler never reads the tenant
// master data (the worker role could not for this job's purpose); a changed IBAN or address cannot change a
// finalized invoice, not even on a retry.
//
// Idempotent: it only acts while `artifacts_status` is `pending`; files are content addressed and write-once; the
// artifact rows are unique per invoice and kind.

export const RENDER_MAX_ATTEMPTS = 5;

export interface RenderDeps extends InvoiceJobDeps {
  readonly storage: FileStore;
}

/** The shape app.finalize_invoice gives: PREFIX-YYYY-NNNN, never the draft placeholder. */
const NUMBER = /^[A-Z0-9]{1,8}-\d{4}-\d{4,}$/;

export function createRenderHandler(deps: RenderDeps): JobHandler {
  return async (context) => {
    const invoiceId = context.payload['invoiceId'];
    if (invoiceId === undefined) throw new JobError('no_invoice_id', false);

    const { invoice, demo } = await context.withJob(async (tx) => ({
      invoice: await getInvoice(tx, invoiceId),
      demo: (await demoSandbox(tx)) !== null,
    }));
    if (!invoice || invoice.artifactsStatus !== 'pending') return; // done by an earlier attempt, or not ours

    const giveUp = async (): Promise<void> => {
      await context.withJob((tx) => setArtifactsStatus(tx, invoiceId, 'failed'));
    };

    try {
      const stored = await renderBoth(invoice, context.tenantId, demo, deps);
      // The validation passed before finalization and the data is frozen: a rejection now is a defect, not a reason
      // to retry. The invoice keeps its number; a person decides ("Erneut erzeugen" runs the job again).
      if (stored === 'rejected') throw new JobError('artifact_rejected', false);
      if (stored === 'unavailable') throw new JobError('services_unavailable');
      await context.withJob(async (tx) => {
        for (const a of stored) await insertArtifact(tx, { invoiceId, ...a });
        await setArtifactsStatus(tx, invoiceId, 'ready');
      });
    } catch (error) {
      // Retry while attempts remain and the failure can pass; on the last attempt, or when it cannot, the invoice
      // says "failed" instead of staying pending forever. The job itself then ends normally.
      const permanent = error instanceof JobError && !error.retryable;
      if (!permanent && context.attempt < RENDER_MAX_ATTEMPTS) throw error;
      await giveUp();
    }
  };
}

interface Stored {
  readonly kind: 'xml' | 'pdf';
  readonly format: EInvoiceFormat;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly storageKey: string;
}

async function renderBoth(
  invoice: InvoiceRecord,
  tenantId: string,
  demo: boolean,
  deps: RenderDeps,
): Promise<Stored[] | 'unavailable' | 'rejected'> {
  const { draft, sellerSnapshot, invoiceNumber } = invoice;
  if (!draft || !sellerSnapshot || !invoiceNumber || !NUMBER.test(invoiceNumber)) {
    throw new JobError('invoice_not_finalized', false);
  }
  if (invoiceNumber === DRAFT_NUMBER) throw new JobError('draft_number', false);
  const full = { ...buildInvoice(draft, sellerSnapshot), number: invoiceNumber };
  const options = {
    services: deps.services,
    demo,
    ...(sellerSnapshot.contact ? { sellerContact: sellerSnapshot.contact } : {}),
  };

  const stored: Stored[] = [];
  const store = async (
    kind: 'xml' | 'pdf',
    format: EInvoiceFormat,
    bytes: Uint8Array,
    sha256: string,
  ) => {
    const storageKey = artifactKey(tenantId, sha256, kind);
    await deps.storage.write(storageKey, bytes);
    stored.push({ kind, format, sha256, sizeBytes: bytes.length, storageKey });
  };

  // XRechnung only when it was chosen (or required) at review; the ZUGFeRD PDF always.
  if (invoice.withXrechnung) {
    const xr = await deps.build(full, 'xrechnung', options);
    if (!xr.ok) return isUnavailable(xr.error) ? 'unavailable' : 'rejected';
    await store('xml', 'xrechnung', xr.value.xml.bytes, xr.value.xml.sha256);
  }

  const zf = await deps.build(full, 'zugferd', options);
  if (!zf.ok) return isUnavailable(zf.error) ? 'unavailable' : 'rejected';
  if (!zf.value.pdf) throw new JobError('no_pdf', false);
  await store('pdf', 'zugferd', zf.value.pdf.bytes, zf.value.pdf.sha256);
  return stored;
}
