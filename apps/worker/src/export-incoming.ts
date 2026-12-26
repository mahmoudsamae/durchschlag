import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { formatCents, INCOMING_MAX_XML_BYTES, INTAKE_LIMITS, INTAKE_MIME } from '@durchschlag/core';
import type { IncomingRecord } from '@durchschlag/db';
import type { ZipEntry } from '@durchschlag/ooxml';
import type { FileStore } from '@durchschlag/storage';

import { csvDocument } from './csv.js';
import { JobError } from './handlers.js';

// The received invoices of a GoBD export (ADR-0021): their own folder and index, the files as they were received
// (and the XML taken out of a PDF), each hashed again before it enters the ZIP. Further files that carried the same
// number with other content were received too and are kept beside their invoice. Names come from our ids, never
// from what a sender wrote.

export interface IncomingBundle {
  readonly record: IncomingRecord;
  readonly repeats: readonly {
    readonly sha256: string;
    readonly storageKey: string;
    readonly mime: string;
  }[];
}

export const INCOMING_FOLDER = 'eingang';

const HEADER = [
  'Ordner',
  'Eingang',
  'Lieferant',
  'Rechnungsnummer',
  'Datum',
  'Zahlbetrag',
  'Waehrung',
  'Status',
  'Pruefung',
  'Original-SHA256',
  'XML-SHA256',
];

const extension = (mime: string): string => (mime === INTAKE_MIME.pdf ? 'pdf' : 'xml');

export async function incomingMembers(
  storage: FileStore,
  bundles: readonly IncomingBundle[],
  dir: string,
  budget: number,
): Promise<{ members: ZipEntry[]; hashes: Record<string, string> }> {
  const members: ZipEntry[] = [];
  const hashes: Record<string, string> = {};
  if (bundles.length === 0) return { members, hashes };
  let used = 0;
  let serial = 0;

  const add = async (name: string, key: string, expected: string, limit: number): Promise<void> => {
    const bytes = await storage.read(key, limit);
    if (!bytes) throw new JobError('artifact_missing', false);
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new JobError('artifact_hash_mismatch', false);
    }
    used += bytes.byteLength;
    if (used > budget) throw new JobError('export_too_large', false);
    serial += 1;
    const path = join(dir, `eingang-${String(serial)}`);
    await writeFile(path, bytes);
    members.push({ name, path });
    hashes[name] = expected;
  };

  const rows: string[][] = [];
  for (const { record, repeats } of bundles) {
    const folder = `${INCOMING_FOLDER}/${record.id}`;
    const original = extension(record.file.mime);
    await add(
      `${folder}/original.${original}`,
      record.file.storageKey,
      record.file.sha256,
      INTAKE_LIMITS.maxUploadBytes,
    );
    // An XML original is the invoice itself; only a PDF has a second file.
    if (record.file.sha256 !== record.xmlSha256) {
      await add(
        `${folder}/rechnung.xml`,
        record.xmlStorageKey,
        record.xmlSha256,
        INCOMING_MAX_XML_BYTES,
      );
    }
    let repeat = 0;
    for (const file of repeats) {
      repeat += 1;
      await add(
        `${folder}/weitere-datei-${String(repeat)}.${extension(file.mime)}`,
        file.storageKey,
        file.sha256,
        INTAKE_LIMITS.maxUploadBytes,
      );
    }
    const invoice = record.content;
    rows.push([
      record.id,
      record.receivedAt.toISOString(),
      invoice.seller.name ?? '',
      invoice.number ?? '',
      invoice.issueDate ?? '',
      record.payableCents === null ? '' : formatCents(record.payableCents as never),
      invoice.currency ?? '',
      record.status,
      record.verdict,
      record.file.sha256,
      record.xmlSha256,
    ]);
  }

  const name = `${INCOMING_FOLDER}/index.csv`;
  const index = csvDocument(HEADER, rows);
  members.push({ name, data: index });
  hashes[name] = createHash('sha256').update(index, 'utf8').digest('hex');
  return { members, hashes };
}
