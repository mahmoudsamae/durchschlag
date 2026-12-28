import { DEMO_LIMITS } from '@durchschlag/core';
import type { WorkerDb } from '@durchschlag/db';
import { removeTenantFiles } from '@durchschlag/storage';

import type { Logger } from './log.js';

// Deleting expired demo sandboxes (ADR-0006). Not a tenant job. The database decides which sandbox may go: it hands out
// an expired one under a lease, and its one purge function refuses everything else. Files go first and the rows last,
// all in one transaction, so a crash at any point leaves the sandbox behind: once the lease runs out it is claimed again.

/** Long enough for the files of one sandbox, short enough that a crash is picked up soon. */
const LEASE_SECONDS = 120;
/** One round ends even if sandboxes expire faster than they are deleted; the next one follows within a minute. */
const MAX_PER_ROUND = 50;

export type DemoCleanupStep = 'claimed' | 'files' | 'rows';

export async function runDemoCleanup(options: {
  readonly db: WorkerDb;
  readonly root: string;
  readonly workerId: string;
  readonly log: Logger;
  readonly leaseSeconds?: number;
  /** Test hook: runs after each step, standing in for a crash there. */
  readonly after?: (step: DemoCleanupStep, tenantId: string) => void;
}): Promise<{ readonly removed: number; readonly failed: number }> {
  const { db, root, workerId, log } = options;
  let removed = 0;
  let failed = 0;
  while (removed + failed < MAX_PER_ROUND) {
    const tenantId = await db.claimExpiredDemo(
      workerId,
      options.leaseSeconds ?? LEASE_SECONDS,
      DEMO_LIMITS.purgeGraceSeconds,
    );
    if (tenantId === null) break;
    const started = performance.now();
    try {
      options.after?.('claimed', tenantId);
      await removeTenantFiles(root, tenantId);
      options.after?.('files', tenantId);
      await db.purgeDemoSandbox(tenantId, workerId);
      options.after?.('rows', tenantId);
      removed += 1;
      log('info', 'demo sandbox deleted', {
        worker_id: workerId,
        duration_ms: Math.round(performance.now() - started),
      });
    } catch (error) {
      // The lease keeps this one out of the current round; a later round tries again.
      failed += 1;
      log('error', 'demo sandbox not deleted', {
        worker_id: workerId,
        code: error instanceof Error ? error.name : 'Error',
      });
    }
  }
  return { removed, failed };
}
