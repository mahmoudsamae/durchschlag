import { unlink } from 'node:fs/promises';

import type { WorkerDb } from '@durchschlag/db';
import { defaultStorageRoot, keyPath, walkStorageKeys } from '@durchschlag/storage';

import type { Logger } from './log.js';

// Periodic storage cleanup (ADR-0018), like mail purge: not a tenant job. Archived artifacts and received files
// (`.../artifacts/`, `.../incoming/`) are never deleted. Files younger than 24 hours stay. Dry-run only logs keys.

const DAY_MS = 24 * 60 * 60 * 1000;

export type CleanupMode = 'off' | 'dry-run' | 'delete';

export function cleanupMode(env: NodeJS.ProcessEnv = process.env): CleanupMode {
  const value = env['STORAGE_CLEANUP'];
  if (value === '1') return 'delete';
  if (value === 'dry-run') return 'dry-run';
  return 'off';
}

export async function runStorageCleanup(options: {
  readonly db: WorkerDb;
  readonly root?: string;
  readonly mode: CleanupMode;
  readonly now?: number;
  readonly log: Logger;
  readonly workerId: string;
}): Promise<{ removed: number; kept: number }> {
  if (options.mode === 'off') return { removed: 0, kept: 0 };
  const root = options.root ?? defaultStorageRoot();
  const now = options.now ?? Date.now();
  const files = await walkStorageKeys(root);
  let removed = 0;
  let kept = 0;
  for (const file of files) {
    if (file.key.includes('/artifacts/') || file.key.includes('/incoming/')) {
      kept += 1;
      continue;
    }
    if (now - file.mtimeMs < DAY_MS) {
      kept += 1;
      continue;
    }
    if (await options.db.storageKeyReferenced(file.key)) {
      kept += 1;
      continue;
    }
    options.log('info', options.mode === 'dry-run' ? 'storage would remove' : 'storage removed', {
      worker_id: options.workerId,
      storage_key: file.key,
    });
    if (options.mode === 'delete') {
      await unlink(keyPath(root, file.key)).catch(() => undefined);
    }
    removed += 1;
  }
  return { removed, kept };
}
