import {
  ExtractionResultSchema,
  INTAKE_LIMITS,
  INTAKE_MIME,
  type InvoiceState,
  transition,
} from '@durchschlag/core';
import {
  createIntakeInvoice,
  enqueueExtract,
  readDocument,
  setInvoiceStatus,
} from '@durchschlag/db';
import {
  convertOfficeToPdf,
  type GotenbergClientOptions,
  type GotenbergError,
  readPdfInfo,
} from '@durchschlag/einvoice';

import { JobError, type JobHandler } from './handlers.js';
import type { FileStore } from '@durchschlag/storage';

// Job `convert` (ADR-0013): the uploaded document becomes the PDF a person reviews, and its invoice is created with
// an EMPTY extraction and moved to `extracting`. In the same transaction it enqueues job `extract` (ADR-0014), which
// fills the extraction and moves the invoice on to `in_review`.
//
// Idempotent, because a job runs at least once: the rendition is write-once and reused when it exists, the invoice
// is one per document (UNIQUE), the extract job is one per document (dedupe key), and every status change is a
// compare-and-set along the core state machine. A rerun after a crash continues where the last attempt stopped.

export interface ConvertDeps {
  readonly storage: FileStore;
  readonly gotenberg: GotenbergClientOptions;
}

/** Largest PDF accepted back from the converter (the upload limit is 10 MB; a rendition may be larger). */
const MAX_RENDITION_BYTES = 40 * 1024 * 1024;

/** 4xx from the converter: the document itself is the problem, retrying cannot help. */
const permanent = (error: GotenbergError): boolean =>
  error.kind === 'gotenberg-response' && error.status >= 400 && error.status < 500;

/** The PDF for review, checked by the converter for page count and encryption. Pure apart from the HTTP calls. */
export async function prepareReviewPdf(
  original: Uint8Array,
  mime: string,
  gotenberg: GotenbergClientOptions,
  existing: Uint8Array | null = null,
): Promise<{ pdf: Uint8Array; pages: number; converted: boolean }> {
  let pdf: Uint8Array;
  let converted = false;
  if (mime === INTAKE_MIME.pdf) {
    pdf = original;
  } else if (existing) {
    pdf = existing; // converted by an earlier attempt
  } else {
    const kind = mime === INTAKE_MIME.docx ? 'docx' : mime === INTAKE_MIME.xlsx ? 'xlsx' : null;
    if (!kind) throw new JobError('type_not_allowed', false);
    const result = await convertOfficeToPdf(original, kind, {
      maxResponseBytes: MAX_RENDITION_BYTES,
      ...gotenberg,
    });
    if (!result.ok) {
      throw permanent(result.error)
        ? new JobError('convert_failed', false)
        : new JobError('converter_unavailable');
    }
    pdf = result.value;
    converted = true;
  }

  const info = await readPdfInfo(pdf, gotenberg);
  if (!info.ok) {
    // A PDF the converter cannot read is broken; an unreachable converter is worth a retry.
    throw permanent(info.error)
      ? new JobError('pdf_malformed', false)
      : new JobError('converter_unavailable');
  }
  if (info.value.encrypted) throw new JobError('pdf_encrypted', false);
  if (info.value.pages > INTAKE_LIMITS.maxPdfPages) {
    throw new JobError('pdf_too_many_pages', false);
  }
  return { pdf, pages: info.value.pages, converted };
}

/** The event that moves an intake invoice one step towards `extracting`, or null once it is there (or past it). */
function nextEvent(state: InvoiceState) {
  return state === 'uploaded' ? ({ type: 'start_extraction' } as const) : null;
}

export function createConvertHandler(deps: ConvertDeps): JobHandler {
  return async (job) => {
    const { payload, signal } = job;
    const withJob = <T>(fn: Parameters<typeof job.withJob<T>>[0]) => job.withJob(fn);
    const documentId = payload['documentId'];
    if (!documentId) throw new JobError('payload_invalid', false);

    const document = await withJob((tx) => readDocument(tx, documentId));
    if (!document) throw new JobError('document_missing', false);

    const original = await deps.storage.read(document.storageKey, INTAKE_LIMITS.maxUploadBytes);
    if (!original) throw new JobError('file_missing', false);
    const renditionKey = `${document.storageKey}.pdf`;
    const existing =
      document.mime === INTAKE_MIME.pdf
        ? null
        : await deps.storage.read(renditionKey, MAX_RENDITION_BYTES);

    const review = await prepareReviewPdf(
      original,
      document.mime,
      { ...deps.gotenberg, signal },
      existing,
    );
    if (signal.aborted) throw new JobError('aborted');
    if (review.converted) await deps.storage.write(renditionKey, review.pdf);

    // One transaction: the invoice exists in `extracting` with its extract job enqueued, or neither exists.
    await withJob(async (tx) => {
      const invoice = await createIntakeInvoice(tx, {
        documentId,
        extraction: ExtractionResultSchema.parse({ lines: [] }),
      });
      let state = invoice.status;
      for (let event = nextEvent(state); event; event = nextEvent(state)) {
        const next = transition(state, event);
        if (!next.ok) throw new JobError('illegal_transition', false);
        if (!(await setInvoiceStatus(tx, invoice.id, state, next.value))) {
          throw new JobError('status_changed'); // another attempt moved it meanwhile: retry reads it again
        }
        state = next.value;
      }
      await enqueueExtract(tx);
    });
  };
}
