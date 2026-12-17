import { randomBytes } from 'node:crypto';
import { link, mkdir, open, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

// The worker's side of file storage (ADR-0013): the same keys and root as apps/web/lib/intake/storage.ts
// (`<tenant id>/<sha256>` and `<tenant id>/<sha256>.pdf`, write-once). Both copies are tested against the same cases;
// a shared package is an open question of ADR-0013.

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const KEY = new RegExp(`^${UUID}/[0-9a-f]{64}(\\.pdf)?$`);

export const isStorageKey = (key: string): boolean => KEY.test(key);

export function defaultStorageRoot(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env['DURCHSCHLAG_STORAGE_DIR'] || join(homedir(), '.durchschlag', 'storage'));
}

export function keyPath(root: string, key: string): string {
  if (!isStorageKey(key)) throw new TypeError('not a storage key');
  const base = resolve(root);
  const path = resolve(base, key);
  if (!path.startsWith(base + sep)) throw new TypeError('storage key outside the root');
  return path;
}

export interface WorkerStorage {
  /** The file, or null when the key does not exist. Refuses a file larger than `maxBytes`. */
  read(key: string, maxBytes: number): Promise<Uint8Array | null>;
  /** Write-once: an existing key is kept. */
  write(key: string, bytes: Uint8Array): Promise<{ created: boolean }>;
}

export class FileTooLargeError extends Error {
  override name = 'FileTooLargeError';
}

export function createWorkerStorage(root: string): WorkerStorage {
  return {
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
    async write(key, bytes) {
      const target = keyPath(root, key);
      await mkdir(dirname(target), { recursive: true });
      const temp = `${target}.${randomBytes(6).toString('hex')}.part`;
      await writeFile(temp, bytes, { flag: 'wx' });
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
  };
}
