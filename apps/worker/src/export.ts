import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { formatCentsDe } from '@durchschlag/core';
import {
  auditHead,
  getExport,
  getInvoice,
  listArtifacts,
  listExportIncoming,
  listExportInvoiceIds,
  listIncomingRepeats,
  readDocument,
  markExportFailed,
  markExportReady,
  markExportRunning,
  recordExportFailure,
} from '@durchschlag/db';
import { EXPORT_ZIP_LIMITS, inspectZipFile, writeZipFile, type ZipEntry } from '@durchschlag/ooxml';
import { exportKey, type FileStore } from '@durchschlag/storage';

import { csvDocument } from './csv.js';
import { incomingMembers, type IncomingBundle } from './export-incoming.js';
import { JobError, type JobHandler } from './handlers.js';

// Job `export` (ADR-0018): builds a GoBD ZIP or an accounting CSV for one tenant. Idempotent: a ready export is left
// alone. Archived files are hashed again before they enter the ZIP; a mismatch fails the export.

export const EXPORT_MAX_ATTEMPTS = 3;
const MAX_BYTES = 200 * 1024 * 1024;

export interface ExportDeps {
  readonly storage: FileStore;
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

async function sha256File(path: string): Promise<{ digest: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    hash.update(buf);
    size += buf.length;
  }
  return { digest: hash.digest('hex'), size };
}

async function verified(
  storage: FileStore,
  key: string,
  expected: string,
  maxBytes: number,
): Promise<Uint8Array> {
  const bytes = await storage.read(key, maxBytes);
  if (!bytes) throw new JobError('artifact_missing', false);
  if (sha256(bytes) !== expected) throw new JobError('artifact_hash_mismatch', false);
  return bytes;
}

export function createExportHandler(deps: ExportDeps): JobHandler {
  return async (job) => {
    const exportId = job.payload['exportId'];
    if (!exportId) throw new JobError('payload_invalid', false);

    const current = await job.withJob((tx) => getExport(tx, exportId));
    if (!current) throw new JobError('export_missing', false);
    if (current.status === 'ready') return;

    await job.withJob((tx) => markExportRunning(tx, exportId));

    const dir = await mkdtemp(join(tmpdir(), 'durchschlag-export-'));
    try {
      const built = await job.withJob(async (tx) => {
        const ids = await listExportInvoiceIds(tx, exportId);
        const invoices = [];
        for (const id of ids) {
          const invoice = await getInvoice(tx, id);
          if (!invoice) continue;
          if (
            invoice.status !== 'finalized' &&
            invoice.status !== 'sent' &&
            invoice.status !== 'cancelled'
          ) {
            continue;
          }
          if (invoice.artifactsStatus !== 'ready') continue;
          invoices.push({ invoice, artifacts: await listArtifacts(tx, id) });
        }
        // Received invoices belong to the GoBD export of a date range, never to the accounting CSV.
        const incoming: IncomingBundle[] = [];
        if (current.kind === 'gobd') {
          for (const record of await listExportIncoming(tx, exportId)) {
            const repeats = [];
            for (const repeat of await listIncomingRepeats(tx, record.id)) {
              const document = await readDocument(tx, repeat.documentId);
              if (document) repeats.push(document);
            }
            incoming.push({ record, repeats });
          }
        }
        return { invoices, incoming, head: await auditHead(tx) };
      });

      if (built.invoices.length === 0 && built.incoming.length === 0) {
        throw new JobError('export_empty', false);
      }

      let archived = 0;
      const files: { name: string; path: string; sha256: string }[] = [];
      const indexRows: string[][] = [];

      for (const { invoice, artifacts } of built.invoices) {
        const number = invoice.invoiceNumber ?? invoice.id;
        const pdf = artifacts.find((a) => a.kind === 'pdf');
        const xml = artifacts.find((a) => a.kind === 'xml');
        if (!pdf) throw new JobError('artifact_missing', false);
        archived += pdf.sizeBytes + (xml?.sizeBytes ?? 0);
        if (archived > MAX_BYTES) throw new JobError('export_too_large', false);

        const pdfBytes = await verified(deps.storage, pdf.storageKey, pdf.sha256, MAX_BYTES);
        const pdfPath = join(dir, `${number}.pdf`);
        await writeFile(pdfPath, pdfBytes);
        files.push({ name: `${number}.pdf`, path: pdfPath, sha256: pdf.sha256 });
        if (xml) {
          const xmlBytes = await verified(deps.storage, xml.storageKey, xml.sha256, MAX_BYTES);
          const xmlPath = join(dir, `${number}.xml`);
          await writeFile(xmlPath, xmlBytes);
          files.push({ name: `${number}.xml`, path: xmlPath, sha256: xml.sha256 });
        }
        const totals = invoice.totals;
        indexRows.push([
          number,
          invoice.draft?.issueDate ?? invoice.sortDate,
          invoice.draft?.buyer.name ?? '',
          totals ? formatCentsDe(totals.taxExclusive) : '',
          totals ? formatCentsDe(totals.taxTotal) : '',
          totals ? formatCentsDe(totals.taxInclusive) : '',
          invoice.documentType,
          invoice.status,
          pdf.sha256,
          xml?.sha256 ?? '',
        ]);
      }

      const header = [
        'Nummer',
        'Datum',
        'Kaeufer',
        'Netto',
        'Steuer',
        'Brutto',
        'Art',
        'Status',
        'PDF-SHA256',
        'XML-SHA256',
      ];
      const indexCsv = csvDocument(header, indexRows);
      const indexXml =
        `<?xml version="1.0" encoding="UTF-8"?>\n<export>\n` +
        indexRows
          .map(
            (r) =>
              `  <invoice number="${escapeXml(r[0] ?? '')}" date="${escapeXml(r[1] ?? '')}" buyer="${escapeXml(r[2] ?? '')}" net="${escapeXml(r[3] ?? '')}" tax="${escapeXml(r[4] ?? '')}" gross="${escapeXml(r[5] ?? '')}" type="${escapeXml(r[6] ?? '')}" status="${escapeXml(r[7] ?? '')}" pdf="${escapeXml(r[8] ?? '')}" xml="${escapeXml(r[9] ?? '')}"/>`,
          )
          .join('\n') +
        `\n</export>\n`;
      const headHash = built.head?.hash ?? '0'.repeat(64);

      let outPath: string;
      let ext: 'zip' | 'csv';
      if (current.kind === 'csv') {
        const csvRows = indexRows.map((r) => r.slice(0, 8));
        outPath = join(dir, 'export.csv');
        await writeFile(
          outPath,
          csvDocument(
            ['Nummer', 'Datum', 'Kaeufer', 'Netto', 'Steuer', 'Brutto', 'Art', 'Status'],
            csvRows,
          ),
          'utf8',
        );
        ext = 'csv';
      } else {
        const members: ZipEntry[] = [
          ...files.map((f) => ({ name: f.name, path: f.path })),
          { name: 'index.csv', data: indexCsv },
          { name: 'index.xml', data: indexXml },
          { name: 'audit-head.txt', data: `${headHash}\n` },
        ];
        const received = await incomingMembers(
          deps.storage,
          built.incoming,
          dir,
          MAX_BYTES - archived,
        );
        members.push(...received.members);
        const manifestFiles: Record<string, string> = { ...received.hashes };
        for (const file of files) manifestFiles[file.name] = file.sha256;
        manifestFiles['index.csv'] = sha256(Buffer.from(indexCsv, 'utf8'));
        manifestFiles['index.xml'] = sha256(Buffer.from(indexXml, 'utf8'));
        manifestFiles['audit-head.txt'] = sha256(Buffer.from(`${headHash}\n`, 'utf8'));
        const manifest = { files: manifestFiles, auditHead: headHash };
        members.push({ name: 'manifest.json', data: `${JSON.stringify(manifest, null, 2)}\n` });
        outPath = join(dir, 'export.zip');
        await writeZipFile(outPath, members);
        const readBack = await inspectZipFile(outPath, EXPORT_ZIP_LIMITS);
        if (readBack.length !== members.length) throw new JobError('export_zip_mismatch', false);
        ext = 'zip';
      }

      const hashed = await sha256File(outPath);
      const key = exportKey(job.tenantId, hashed.digest, ext);
      await deps.storage.put(key, outPath);
      await job.withJob((tx) =>
        markExportReady(tx, exportId, {
          sizeBytes: hashed.size,
          sha256: hashed.digest,
          storageKey: key,
          auditHeadHash: headHash,
          invoiceCount: built.invoices.length,
        }),
      );
    } catch (error) {
      const code = error instanceof JobError ? error.code : 'export_failed';
      await job.withJob(async (tx) => {
        await markExportFailed(tx, exportId, code.slice(0, 80));
        await recordExportFailure(tx, exportId, code.replace(/[^a-z0-9_]/g, '_').slice(0, 40));
      });
      throw error instanceof JobError ? error : new JobError('export_failed');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
