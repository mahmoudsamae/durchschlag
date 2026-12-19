import yauzl, { type Entry, type ZipFile } from 'yauzl';

import { INTAKE_LIMITS } from '@durchschlag/core';

import { unsafeEntryName } from './ooxml.js';

// The same yauzl safety path as the upload check (ADR-0013): central directory, names, encryption, sizes.
// OOXML type checks stay in ooxml.ts; an export ZIP is not a DOCX.

const ZIP_OPTIONS = {
  lazyEntries: true,
  autoClose: false,
  decodeStrings: false,
  validateEntrySizes: true,
} as const;

export interface ZipInspectLimits {
  readonly maxEntries: number;
  readonly maxUncompressedBytes: number;
}

export const EXPORT_ZIP_LIMITS: ZipInspectLimits = {
  maxEntries: 5000,
  maxUncompressedBytes: 220 * 1024 * 1024,
};

export interface ZipMember {
  readonly name: string;
  readonly bytes: Buffer;
}

function entryName(entry: Entry): string {
  const raw: Buffer = Buffer.isBuffer(entry.fileNameRaw)
    ? entry.fileNameRaw
    : Buffer.from(entry.fileName);
  return raw.toString('utf8');
}

/** Reads a ZIP from disk with the upload safety checks. Returns every member's bytes. */
export async function inspectZipFile(
  path: string,
  limits: ZipInspectLimits = {
    maxEntries: INTAKE_LIMITS.maxZipEntries,
    maxUncompressedBytes: INTAKE_LIMITS.maxZipUncompressedBytes,
  },
): Promise<ZipMember[]> {
  const zip: ZipFile = await yauzl.openPromise(path, ZIP_OPTIONS);
  try {
    if (zip.entryCount > limits.maxEntries) throw new Error('zip_too_many_entries');
    const entries: Entry[] = await new Promise((resolve, reject) => {
      const found: Entry[] = [];
      zip.on('entry', (entry: Entry) => {
        found.push(entry);
        if (found.length > limits.maxEntries) {
          reject(new Error('zip_too_many_entries'));
          return;
        }
        zip.readEntry();
      });
      zip.once('end', () => {
        resolve(found);
      });
      zip.once('error', () => {
        reject(new Error('zip_malformed'));
      });
      zip.readEntry();
    });
    const members: ZipMember[] = [];
    let total = 0;
    const seen = new Set<string>();
    for (const entry of entries) {
      const name = entryName(entry);
      if (unsafeEntryName(name)) throw new Error('zip_path_traversal');
      if (seen.has(name.toLowerCase())) throw new Error('zip_malformed');
      seen.add(name.toLowerCase());
      if (entry.isEncrypted()) throw new Error('zip_malformed');
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        total += chunk.length;
        if (total > limits.maxUncompressedBytes) throw new Error('zip_bomb');
        chunks.push(chunk);
      }
      members.push({ name, bytes: Buffer.concat(chunks) });
    }
    return members;
  } finally {
    zip.close();
  }
}
