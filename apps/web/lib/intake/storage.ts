import { randomBytes } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { copyFile, link, mkdir, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

// File storage (ADR-0013). Keys are `<tenant id>/<sha256>` for an upload and `<tenant id>/<sha256>.pdf` for its PDF
// rendition: content addressed, so the same bytes are the same file, and write-once. The browser never sees a key or
// a path; it gets a short-lived signed URL of the files route (signing.ts). The local-disk implementation lives
// outside the web root (default ~/.durchschlag/storage, or DURCHSCHLAG_STORAGE_DIR). The worker has its own copy of
// the key rules (apps/worker/src/storage.ts); both are tested against the same cases.

export interface StorageAdapter {
  /** Stores the file at `sourcePath` under `key`. Write-once: an existing key is kept (same key = same bytes). */
  put(key: string, sourcePath: string): Promise<{ created: boolean }>;
  getStream(key: string): ReadStream;
  /** URL of the files route for a document, valid for `ttlSeconds` (signing.ts). */
  signedUrl(input: { tenantId: string; documentId: string }, ttlSeconds?: number): string;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const KEY = new RegExp(`^${UUID}/[0-9a-f]{64}(\\.pdf)?$`);

export const isStorageKey = (key: string): boolean => KEY.test(key);
export const originalKey = (tenantId: string, sha256: string): string => `${tenantId}/${sha256}`;
/** The PDF shown in review: the original for a PDF, the converted file for DOCX/XLSX. */
export const reviewPdfKey = (storageKey: string, mime: string): string =>
  mime === 'application/pdf' ? storageKey : `${storageKey}.pdf`;

export function defaultStorageRoot(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env['DURCHSCHLAG_STORAGE_DIR'] || join(homedir(), '.durchschlag', 'storage'));
}

/** The absolute path of a key, refusing anything that is not exactly a key or would leave the root. */
export function keyPath(root: string, key: string): string {
  if (!isStorageKey(key)) throw new TypeError('not a storage key');
  const base = resolve(root);
  const path = resolve(base, key);
  if (!path.startsWith(base + sep)) throw new TypeError('storage key outside the root');
  return path;
}

export function createLocalStorage(
  root: string,
  sign: StorageAdapter['signedUrl'],
): StorageAdapter {
  return {
    async put(key, sourcePath) {
      const target = keyPath(root, key);
      await mkdir(dirname(target), { recursive: true });
      // Copy next to the target, then hard-link: link() fails when the target exists, so a finished file is never
      // replaced and a reader never sees a half-written one.
      const temp = `${target}.${randomBytes(6).toString('hex')}.part`;
      await copyFile(sourcePath, temp);
      try {
        await link(temp, target);
        return { created: true };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { created: false };
        throw error;
      } finally {
        await unlink(temp).catch(() => undefined);
      }
    },
    getStream(key) {
      return createReadStream(keyPath(root, key));
    },
    signedUrl: sign,
  };
}
