import { randomBytes } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import {
  copyFile,
  link,
  mkdir,
  open,
  readdir,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

// File storage (ADR-0013, ADR-0017). Used by the web app and the worker; before this package each had its own copy of
// the key rules. The local-disk store lives outside the web root (default ~/.durchschlag/storage, or
// DURCHSCHLAG_STORAGE_DIR). The browser never sees a key or a path.

export const PACKAGE_NAME = '@durchschlag/storage';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SHA = '[0-9a-f]{64}';
const KEY = new RegExp(
  `^${UUID}/(?:${SHA}(?:\\.pdf)?|artifacts/${SHA}\\.(?:xml|pdf)|exports/${SHA}\\.(?:zip|csv)|incoming/${SHA}\\.xml)$`,
);

export const isStorageKey = (key: string): boolean => KEY.test(key);

/** An uploaded original. */
export const originalKey = (tenantId: string, sha256: string): string => `${tenantId}/${sha256}`;

/** The PDF shown in review: the original for a PDF, the converted file for DOCX/XLSX. */
export const reviewPdfKey = (storageKey: string, mime: string): string =>
  mime === 'application/pdf' ? storageKey : `${storageKey}.pdf`;

/** A final artifact of a finalized invoice: addressed by the hash of its bytes. */
export const artifactKey = (tenantId: string, sha256: string, kind: 'xml' | 'pdf'): string =>
  `${tenantId}/artifacts/${sha256}.${kind}`;

/** A finished export, addressed by the hash of its bytes. GoBD is a ZIP; the accounting CSV is a CSV. */
export const exportKey = (tenantId: string, sha256: string, ext: 'zip' | 'csv' = 'zip'): string =>
  `${tenantId}/exports/${sha256}.${ext}`;

/**
 * The XML of a received e-invoice, and the validator's report about it: addressed by the hash of the bytes. Never
 * deleted by the cleanup (GoBD, ADR-0021).
 */
export const incomingKey = (tenantId: string, sha256: string): string =>
  `${tenantId}/incoming/${sha256}.xml`;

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

export class FileTooLargeError extends Error {
  override name = 'FileTooLargeError';
}

export interface FileStore {
  /** Stores the file at `sourcePath` under `key`. Write-once: an existing key is kept (same key = same bytes). */
  put(key: string, sourcePath: string): Promise<{ created: boolean }>;
  /** Stores bytes under `key`. Write-once like `put`. */
  write(key: string, bytes: Uint8Array): Promise<{ created: boolean }>;
  /** The file, or null when the key does not exist. Refuses a file larger than `maxBytes`. */
  read(key: string, maxBytes: number): Promise<Uint8Array | null>;
  getStream(key: string): ReadStream;
}

/** Publishes a finished temp file under its final name without ever replacing an existing file. */
async function publish(temp: string, target: string): Promise<{ created: boolean }> {
  try {
    await link(temp, target);
    return { created: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { created: false };
    throw error;
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

export function createLocalStorage(root: string): FileStore {
  const tempFor = async (target: string): Promise<string> => {
    await mkdir(dirname(target), { recursive: true });
    return `${target}.${randomBytes(6).toString('hex')}.part`;
  };
  return {
    async put(key, sourcePath) {
      const target = keyPath(root, key);
      const temp = await tempFor(target);
      await copyFile(sourcePath, temp);
      return publish(temp, target);
    },
    async write(key, bytes) {
      const target = keyPath(root, key);
      const temp = await tempFor(target);
      await writeFile(temp, bytes, { flag: 'wx' });
      return publish(temp, target);
    },
    async read(key, maxBytes) {
      let file;
      try {
        file = await open(keyPath(root, key), 'r');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
      try {
        const { size } = await file.stat();
        if (size > maxBytes) throw new FileTooLargeError('stored file exceeds the limit');
        return new Uint8Array(await file.readFile());
      } finally {
        await file.close();
      }
    },
    getStream: (key) => createReadStream(keyPath(root, key)),
  };
}

export interface StoredFile {
  readonly key: string;
  readonly mtimeMs: number;
}

const TENANT_DIR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Deletes everything stored for one tenant. Only for an expired demo sandbox (ADR-0006); the caller has claimed it. The
 * name must be exactly a tenant id, so the path cannot leave the root, and a link is removed, never followed. Nothing
 * there is fine: a repeated run changes nothing.
 */
export async function removeTenantFiles(root: string, tenantId: string): Promise<void> {
  if (!TENANT_DIR.test(tenantId)) throw new TypeError('not a tenant id');
  await rm(join(resolve(root), tenantId), { recursive: true, force: true, maxRetries: 3 });
}

/** Every storage key under `root`, with its modification time. Unknown names are skipped. */
export async function walkStorageKeys(root: string): Promise<StoredFile[]> {
  const out: StoredFile[] = [];
  let tenants: string[];
  try {
    tenants = await readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  for (const tenant of tenants) {
    if (!TENANT_DIR.test(tenant)) continue;
    const dir = join(root, tenant);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name === 'artifacts' || name === 'exports' || name === 'incoming') {
        const nested = await readdir(join(dir, name)).catch(() => [] as string[]);
        for (const file of nested) {
          const key = `${tenant}/${name}/${file}`;
          if (!isStorageKey(key)) continue;
          const info = await stat(join(dir, name, file)).catch(() => null);
          if (info?.isFile()) out.push({ key, mtimeMs: info.mtimeMs });
        }
        continue;
      }
      const key = `${tenant}/${name}`;
      if (!isStorageKey(key)) continue;
      const info = await stat(join(dir, name)).catch(() => null);
      if (info?.isFile()) out.push({ key, mtimeMs: info.mtimeMs });
    }
  }
  return out;
}
