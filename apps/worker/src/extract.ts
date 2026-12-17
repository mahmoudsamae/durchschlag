import {
  emptyExtraction,
  ENGINE_VERSION,
  extractDeterministic,
  fingerprintOf,
  TemplateMappingSchema,
} from '@durchschlag/ai';
import {
  type ExtractionErrorCode,
  INTAKE_LIMITS,
  type InvoiceState,
  isExtractionErrorCode,
  type TextModel,
  transition,
} from '@durchschlag/core';
import {
  findTemplate,
  insertExtraction,
  intakeInvoiceOf,
  latestExtraction,
  readDocument,
  setInvoiceExtraction,
  setInvoiceStatus,
} from '@durchschlag/db';

import { readTextModel } from './extract/text-model.js';
import type { PdfReadOptions } from './extract/pdf.js';
import { JobError, type JobHandler } from './handlers.js';
import type { WorkerStorage } from './storage.js';

// Job `extract` (ADR-0014): follows `convert`. Deterministic only, no model call:
//   Tier 0  an extraction of this document exists (same bytes, same tenant = same document): reuse it;
//   Tier 1b a template of this tenant matches the layout fingerprint: apply it (rules fill the rest);
//   Tier 1a rules;
//   Tier 4  nothing readable (no text layer, a limit, a broken file): an empty extraction with its code.
// Every outcome reaches `in_review`: a person always confirms, and a document the rules cannot read is typed in.
//
// Idempotent: the extraction row is appended once per run that computed one, a rerun reuses it (Tier 0), the
// invoice is updated and moved by compare-and-set in one transaction.

export { ENGINE_VERSION };

export interface ExtractDeps {
  readonly storage: WorkerStorage;
  readonly pdf?: Omit<PdfReadOptions, 'signal'>;
}

function nextEvent(state: InvoiceState) {
  switch (state) {
    case 'extracting':
      return { type: 'extraction_succeeded' } as const;
    case 'extracted':
      return { type: 'start_review' } as const;
    default:
      return null;
  }
}

export function createExtractHandler(deps: ExtractDeps): JobHandler {
  return async (job) => {
    const { payload, signal } = job;
    const withJob = <T>(fn: Parameters<typeof job.withJob<T>>[0]) => job.withJob(fn);
    const documentId = payload['documentId'];
    if (!documentId) throw new JobError('payload_invalid', false);

    const found = await withJob(async (tx) => ({
      document: await readDocument(tx, documentId),
      invoice: await intakeInvoiceOf(tx, documentId),
      cached: await latestExtraction(tx, documentId, { withTextModel: false }),
    }));
    if (!found.document) throw new JobError('document_missing', false);
    if (!found.invoice) throw new JobError('invoice_missing', false);
    if (nextEvent(found.invoice.status) === null) return; // already in review (or past it): nothing to do

    let result = found.cached?.result;
    if (!found.cached) {
      const started = performance.now();
      const bytes = await deps.storage.read(
        found.document.storageKey,
        INTAKE_LIMITS.maxUploadBytes,
      );
      if (!bytes) throw new JobError('file_missing', false);
      const read = await readTextModel(bytes, found.document.mime, { ...deps.pdf, signal });
      if (signal.aborted) throw new JobError('aborted');
      const readMs = performance.now() - started;

      let model: TextModel | null = null;
      let templateId: string | null = null;
      let extraction;
      let templateMs = 0;
      if (read.ok) {
        model = read.model;
        const fingerprint = fingerprintOf(model);
        const t = performance.now();
        const template = fingerprint ? await withJob((tx) => findTemplate(tx, fingerprint)) : null;
        // A stored mapping is data like any other: validated before use, ignored when it does not fit.
        const mapping = template ? TemplateMappingSchema.safeParse(template.mapping) : null;
        templateMs = performance.now() - t;
        extraction = extractDeterministic(model, mapping?.success ? mapping.data : null);
        if (extraction.provenance.tier === 'template' && template) templateId = template.id;
      } else {
        const code: ExtractionErrorCode = isExtractionErrorCode(read.code)
          ? read.code
          : 'text_model_malformed';
        extraction = emptyExtraction(code);
      }
      const durationMs = performance.now() - started;
      result = extraction.result;
      const record = extraction;
      await withJob((tx) =>
        insertExtraction(tx, {
          documentId,
          tier: record.provenance.tier,
          result: record.result,
          provenance: record.provenance,
          textModel: model,
          engineVersion: ENGINE_VERSION,
          templateId,
          durationMs,
          timings: {
            read: readMs,
            template: templateMs,
            extract: durationMs - readMs - templateMs,
          },
        }),
      );
    }

    // One transaction: the invoice carries the extraction and is in review, or neither changed.
    const extraction = result;
    if (!extraction) throw new JobError('extraction_missing', false);
    await withJob(async (tx) => {
      const invoice = await intakeInvoiceOf(tx, documentId);
      if (!invoice) throw new JobError('invoice_missing', false);
      let state = invoice.status;
      if (state === 'extracting') await setInvoiceExtraction(tx, invoice.id, extraction);
      for (let event = nextEvent(state); event; event = nextEvent(state)) {
        const next = transition(state, event);
        if (!next.ok) throw new JobError('illegal_transition', false);
        if (!(await setInvoiceStatus(tx, invoice.id, state, next.value))) {
          throw new JobError('status_changed');
        }
        state = next.value;
      }
    });
  };
}
