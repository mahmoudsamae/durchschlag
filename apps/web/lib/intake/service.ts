import { INTAKE_LIMITS, isIntakeErrorCode, type IntakeErrorCode } from '@durchschlag/core';
import {
  convertDedupeKey,
  documentUploadInfo,
  enqueueJob,
  type IntakeStatus,
  registerDocument,
  type Tx,
} from '@durchschlag/db';

import { displayName, receiveUpload } from './receive';
import { originalKey, type StorageAdapter } from './storage';
import { validateUpload } from './validate';

// The upload use case (ADR-0013): receive with a byte cap, validate by content, store write-once, then register the
// document and enqueue its convert job in ONE transaction. A duplicate upload is the same document and the same job
// (UNIQUE constraints), so a retry or a double click never creates work twice. The file is stored before the
// transaction: if the transaction fails, an unreferenced content-addressed file remains and the next upload of the
// same bytes reuses it.

export interface IntakeDeps {
  readonly tenantId: string;
  readonly storage: StorageAdapter;
  /** A transaction in the tenant of the request. */
  withTenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

export type UploadResult =
  | {
      readonly ok: true;
      readonly documentId: string;
      readonly jobId: string;
      /** True when this tenant had uploaded the same bytes before. */
      readonly duplicate: boolean;
      readonly uploadedAt?: string;
      readonly invoiceId?: string | null;
    }
  | { readonly ok: false; readonly code: IntakeErrorCode };

/** Retries are cheap for conversion, but a file that fails three times needs a person. */
const CONVERT_MAX_ATTEMPTS = 3;

export async function acceptUpload(
  deps: IntakeDeps,
  body: ReadableStream<Uint8Array> | null,
  fileNameHeader: string | null,
  maxBytes: number = INTAKE_LIMITS.maxUploadBytes,
): Promise<UploadResult> {
  const received = await receiveUpload(body, { maxBytes });
  if (!received.ok) return received;
  try {
    const verdict = await validateUpload(received.path, received.size);
    if (!verdict.ok) return verdict;
    const storageKey = originalKey(deps.tenantId, received.sha256);
    await deps.storage.put(storageKey, received.path);
    return await deps.withTenant(async (tx) => {
      const document = await registerDocument(tx, {
        sha256: received.sha256,
        mime: verdict.mime,
        sizeBytes: received.size,
        displayName: displayName(fileNameHeader),
        storageKey,
        activeContent: verdict.activeContent,
      });
      const job = await enqueueJob(tx, {
        type: 'convert',
        dedupeKey: convertDedupeKey(document.id),
        payload: { documentId: document.id },
        maxAttempts: CONVERT_MAX_ATTEMPTS,
      });
      const duplicate = !document.created;
      const info = duplicate ? await documentUploadInfo(tx, document.id) : null;
      return {
        ok: true,
        documentId: document.id,
        jobId: job.id,
        duplicate,
        ...(info ? { uploadedAt: info.uploadedAt.toISOString(), invoiceId: info.invoiceId } : {}),
      };
    });
  } finally {
    await received.cleanup();
  }
}

/** The steps of the upload screen after "Hochgeladen". */
export type IntakeStage = 'checked' | 'converted' | 'ready' | 'failed';

export interface IntakeView {
  readonly stage: IntakeStage;
  readonly invoiceId?: string;
  readonly error?: IntakeErrorCode;
}

/** What the upload screen shows for a document's intake status. */
export function intakeView(status: IntakeStatus): IntakeView {
  const { invoice, job } = status;
  if (invoice && !['uploaded', 'extracting', 'extracted'].includes(invoice.status)) {
    return { stage: 'ready', invoiceId: invoice.id };
  }
  if (job?.status === 'dead') {
    return {
      stage: 'failed',
      error: isIntakeErrorCode(job.lastError) ? job.lastError : 'convert_failed',
    };
  }
  if (invoice) return { stage: 'converted', invoiceId: invoice.id };
  return { stage: 'checked' };
}
