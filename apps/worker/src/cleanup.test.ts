import { mkdtempSync, rmSync, utimesSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createWorkerDb } from '@durchschlag/db';
import { afterAll, describe, expect, it } from 'vitest';

import { runStorageCleanup } from './cleanup.js';
import { env } from './test-support.js';

const root = mkdtempSync(join(tmpdir(), 'durchschlag-clean-'));
const db = createWorkerDb(env.workerUrl, { max: 2 });
const tenant = '11111111-1111-4111-8111-111111111111';
const sha = 'e'.repeat(64);

afterAll(async () => {
  await db.close();
  rmSync(root, { recursive: true, force: true });
});

describe('storage cleanup', () => {
  it('dry-run leaves an orphan, delete removes it, artifacts stay', async () => {
    mkdirSync(join(root, tenant, 'artifacts'), { recursive: true });
    const orphan = join(root, tenant, sha);
    const artifact = join(root, tenant, 'artifacts', `${sha}.pdf`);
    writeFileSync(orphan, 'orphan');
    writeFileSync(artifact, 'pdf');
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    utimesSync(orphan, old, old);
    utimesSync(artifact, old, old);

    const dry = await runStorageCleanup({
      db,
      root,
      mode: 'dry-run',
      log: () => undefined,
      workerId: 'clean-test',
    });
    expect(dry.removed).toBeGreaterThanOrEqual(1);
    expect(existsSync(orphan)).toBe(true);

    await runStorageCleanup({
      db,
      root,
      mode: 'delete',
      log: () => undefined,
      workerId: 'clean-test',
    });
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(artifact)).toBe(true);
  });
});
