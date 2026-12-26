import { createHash } from 'node:crypto';

import {
  addDays,
  customerMatchKey,
  type IncomingDifference,
  incomingCents,
  incomingIbans,
  incomingWarnings,
  type IncomingInvoice,
  type IncomingRefusalCode,
  INTAKE_LIMITS,
  INTAKE_MIME,
  normalizeVatId,
  TenantMasterDataSchema,
} from '@durchschlag/core';
import {
  enqueueIncomingValidate,
  findRecordedInvoice,
  readIncomingFile,
  readMasterForValidation,
  insertIncoming,
  lockIncomingReceipt,
  readDocument,
  type RecordedMatch,
  sellerHistory,
  settleIncomingFile,
} from '@durchschlag/db';
import { parseIncomingXml, readIncomingInvoice } from '@durchschlag/einvoice';
import { type FileStore, incomingKey } from '@durchschlag/storage';

import { readPdfInvoiceXml } from './extract/pdf-attachments.js';
import { JobError, type JobHandler } from './handlers.js';

// Job `receive` (ADR-0021): a stored file becomes a recorded incoming invoice. The XML is the file itself or the
// attachment of the PDF (read in an isolated process); it goes through the hardened parser before anything else
// reads it. What the file is not, is recorded on the file as a code. What the invoice says is recorded as written.
//
// Idempotent: a settled file is left alone, the XML is stored write-once under its hash, and the invoice, the
// file's outcome and the validation job are one transaction. A tenant lock serializes these transactions, so two
// files arriving together see each other.

export interface ReceiveDeps {
  readonly storage: FileStore;
  /** The attachment reader, replaceable in tests. */
  readonly readAttachment?: typeof readPdfInvoiceXml;
}

export const RECEIVE_MAX_ATTEMPTS = 5;

/** A calendar date PostgreSQL can hold (it has no year 0), or null. */
const columnDate = (iso: string | null): string | null =>
  iso !== null && iso >= '0001-01-01' && iso <= '9999-12-31' ? iso : null;

/** The first Skonto deadline: the shortest period, counted from the invoice date ([VERIFY], ADR-0020). */
function firstSkontoDate(invoice: IncomingInvoice): string | null {
  const days = invoice.skonto.map((s) => s.days);
  const issue = columnDate(invoice.issueDate);
  if (issue === null || days.length === 0 || issue > '9000-01-01') return null;
  return addDays(issue, Math.min(...days));
}

/** How a second file with the same seller and number differs from the recorded invoice. */
export function differencesOf(
  recorded: RecordedMatch,
  next: { readonly xmlSha256: string; readonly invoice: IncomingInvoice },
): IncomingDifference[] {
  if (recorded.xmlSha256 === next.xmlSha256) return [];
  const out: IncomingDifference[] = [];
  if (recorded.ibans !== incomingIbans(next.invoice)) out.push('iban');
  if (recorded.payableCents !== incomingCents(next.invoice.totals.payable)) out.push('payable');
  if (recorded.issueDate !== columnDate(next.invoice.issueDate)) out.push('issueDate');
  if (recorded.dueDate !== columnDate(next.invoice.dueDate)) out.push('dueDate');
  return out.length === 0 ? ['content'] : out;
}

export function createReceiveHandler(deps: ReceiveDeps): JobHandler {
  const readAttachment = deps.readAttachment ?? readPdfInvoiceXml;
  return async (context) => {
    const documentId = context.payload['documentId'];
    if (documentId === undefined) throw new JobError('no_document_id', false);
    try {
      await receive(documentId);
    } catch (error) {
      // Out of attempts: the file says so instead of waiting forever. Uploading it again starts over.
      if (context.attempt >= RECEIVE_MAX_ATTEMPTS) await refuse(documentId, 'processing_failed');
      throw error;
    }

    async function refuse(id: string, code: IncomingRefusalCode): Promise<void> {
      await context.withJob((tx) => settleIncomingFile(tx, id, { outcome: 'refused', code }));
    }

    async function receive(id: string): Promise<void> {
      const { document, file } = await context.withJob(async (tx) => ({
        document: await readDocument(tx, id),
        file: await readIncomingFile(tx, id),
      }));
      if (!document || file?.outcome !== 'pending') return;

      const original = await deps.storage.read(document.storageKey, INTAKE_LIMITS.maxUploadBytes);
      if (!original) throw new JobError('file_missing');

      let xml = original;
      let extraAttachments = 0;
      if (document.mime === INTAKE_MIME.pdf) {
        const attachment = await readAttachment(original, { signal: context.signal });
        if (context.signal.aborted) throw new JobError('aborted');
        if (!attachment.ok) return refuse(id, attachment.code);
        xml = attachment.xml;
        extraAttachments = attachment.otherXml;
      }

      const parsed = parseIncomingXml(xml);
      if (!parsed.ok) return refuse(id, parsed.code);
      const invoice = readIncomingInvoice(parsed);
      const xmlSha256 = createHash('sha256').update(xml).digest('hex');
      const xmlStorageKey = incomingKey(context.tenantId, xmlSha256);
      await deps.storage.write(xmlStorageKey, xml);

      await record(id, invoice, {
        xmlSha256,
        xmlStorageKey,
        size: xml.byteLength,
        extraAttachments,
      });
    }

    async function record(
      id: string,
      invoice: IncomingInvoice,
      stored: {
        readonly xmlSha256: string;
        readonly xmlStorageKey: string;
        readonly size: number;
        readonly extraAttachments: number;
      },
    ): Promise<void> {
      const vat = normalizeVatId(invoice.seller.vatId ?? '');
      const sellerVatId = vat === '' ? null : vat;
      const sellerNameKey = customerMatchKey(invoice.seller.name ?? '');

      await context.withJob(async (tx) => {
        await lockIncomingReceipt(tx);
        if ((await readIncomingFile(tx, id))?.outcome !== 'pending') return;
        const recorded = await findRecordedInvoice(tx, {
          xmlSha256: stored.xmlSha256,
          sellerVatId,
          invoiceNumber: invoice.number ?? '',
        });
        if (recorded) {
          const differences = differencesOf(recorded, { xmlSha256: stored.xmlSha256, invoice });
          await settleIncomingFile(tx, id, {
            outcome: 'duplicate',
            incomingId: recorded.id,
            differences,
            otherIban: differences.includes('iban') ? incomingIbans(invoice) : null,
          });
          return;
        }
        const history = await sellerHistory(tx, {
          vatId: sellerVatId,
          nameKey: sellerNameKey,
          invoiceNumber: invoice.number ?? '',
        });
        const master = TenantMasterDataSchema.safeParse(
          (await readMasterForValidation(tx))?.master,
        );
        const warnings = incomingWarnings(invoice, {
          previousCount: history.count,
          lastIbans: history.lastIbans,
          trustedIbans: history.trustedIbans,
          sameNumber: history.sameNumber,
          company: master.success
            ? { name: master.data.seller.name, vatId: master.data.seller.vatId ?? null }
            : null,
          extraAttachments: stored.extraAttachments,
        });
        const incomingId = await insertIncoming(tx, {
          documentId: id,
          xmlSha256: stored.xmlSha256,
          xmlSizeBytes: stored.size,
          xmlStorageKey: stored.xmlStorageKey,
          content: invoice,
          warnings,
          sellerNameKey,
          sellerVatId,
          skontoDate: firstSkontoDate(invoice),
          payableCents: incomingCents(invoice.totals.payable),
          ibans: incomingIbans(invoice),
          bankWarning: warnings.some((w) => w.code === 'bank_changed'),
        });
        await settleIncomingFile(tx, id, { outcome: 'recorded', incomingId });
        await enqueueIncomingValidate(tx, incomingId);
      });
    }
  };
}
