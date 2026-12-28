import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEMO_LIMITS } from '@durchschlag/core';
import {
  createDb,
  demoSandbox,
  hashToken,
  newToken,
  resolveSession,
  startDemo,
} from '@durchschlag/db';
import pg from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';

import type { Member } from '../auth/context';
import type { IntakeDeps } from '../intake/service';
import { createLocalStorage } from '../intake/storage';
import { DEMO_COMPANY } from './company';
import { demoIncoming, demoOriginals } from './content';
import { advanceDemoSeed } from './seed';

// The seed without a worker: what one call does by itself, repeated and in parallel, the queue for a place, and the
// end when no service answers. The whole seed with the real worker and validators: seed.services.test.ts.

declare module 'vitest' {
  export interface ProvidedContext {
    db: { migratorUrl: string; appUrl: string; workerUrl: string };
  }
}

const env = inject('db');
const db = createDb(env.appUrl, { max: 12 });
const storage = createLocalStorage(mkdtempSync(join(tmpdir(), 'ds-seed-')), () => '');
afterAll(() => db.close());

async function sql<T extends pg.QueryResultRow>(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: env.migratorUrl });
  await client.connect();
  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}

async function sandbox(): Promise<{ member: Member; deps: IntakeDeps }> {
  const secret = newToken();
  const result = await db.withAnonymous((tx) =>
    startDemo(tx, {
      tokenHash: randomBytes(32),
      ipBucket: `d:${randomUUID()}`,
      sessionHash: hashToken(secret),
      previousHash: null,
      companyName: DEMO_COMPANY,
    }),
  );
  const info = await db.withAnonymous((tx) => resolveSession(tx, hashToken(secret), 3600));
  if (result !== 'started' || !info?.tenantId || !info.role) throw new Error(result);
  const { tenantId, userId } = info;
  return {
    member: { ...info, secret, tenantId, role: info.role },
    deps: { tenantId, storage, withTenant: (fn) => db.withTenant({ tenantId, userId }, fn) },
  };
}
const counts = async (tenantId: string) =>
  (
    await sql(
      `SELECT (SELECT count(*)::int FROM customers WHERE tenant_id = $1) AS customers,
              (SELECT count(*)::int FROM documents WHERE tenant_id = $1) AS documents,
              (SELECT count(*)::int FROM jobs WHERE tenant_id = $1) AS jobs,
              (SELECT count(*)::int FROM tenant_master_data WHERE tenant_id = $1) AS master`,
      [tenantId],
    )
  ).rows[0];

describe('content', () => {
  it('the same day gives the same bytes, so a repeated step finds its document', async () => {
    const all = async () =>
      [...demoOriginals('2027-01-02'), ...(await demoIncoming('2027-01-02'))].map((f) =>
        Buffer.from(f.bytes).toString('base64'),
      );
    const first = await all();
    expect(await all()).toEqual(first);
    expect(new Set(first).size).toBe(7);
  });
});

describe('advanceDemoSeed without a worker', () => {
  it('repeated and parallel calls create everything once', async () => {
    const { member, deps } = await sandbox();
    const results = await Promise.all([1, 2, 3].map(() => advanceDemoSeed(member, deps)));
    expect(results.every((r) => r.state === 'seeding')).toBe(true);
    await advanceDemoSeed(member, deps);
    // Five spreadsheets and the FIRST received invoice; the second waits until that one is recorded.
    expect(await counts(member.tenantId)).toEqual({
      customers: 3,
      documents: 6,
      jobs: 6,
      master: 1,
    });
  });

  it('at most five at a time; the next one waits and starts when a place is free', async () => {
    await sql(`UPDATE demo_sandboxes SET seed_state = 'ready', seed_until = NULL`);
    const all = [];
    for (let i = 0; i <= DEMO_LIMITS.maxSeeding; i += 1) all.push(await sandbox());
    const states = [];
    for (const s of all) states.push((await advanceDemoSeed(s.member, s.deps)).state);
    expect(states).toEqual([...Array<string>(DEMO_LIMITS.maxSeeding).fill('seeding'), 'waiting']);
    const last = all.at(-1);
    if (!last) throw new Error('no sandbox');
    expect(await counts(last.member.tenantId)).toMatchObject({ documents: 0, master: 0 });

    await sql(
      `UPDATE demo_sandboxes SET seed_state = 'ready', seed_until = NULL WHERE tenant_id = $1`,
      [all[0]?.member.tenantId],
    );
    expect((await advanceDemoSeed(last.member, last.deps)).state).toBe('seeding');
  });

  it('gives up after three minutes and opens the sandbox with what is there', async () => {
    await sql(`UPDATE demo_sandboxes SET seed_state = 'ready', seed_until = NULL`);
    const { member, deps } = await sandbox();
    expect((await advanceDemoSeed(member, deps)).state).toBe('seeding');
    expect((await advanceDemoSeed(member, deps, Date.now() + 2 * 60_000)).state).toBe('seeding');
    const end = await advanceDemoSeed(member, deps, Date.now() + 4 * 60_000);
    expect(end).toMatchObject({ state: 'ready', incomplete: true });
    expect(await deps.withTenant((tx) => demoSandbox(tx))).toMatchObject({
      seedState: 'ready',
      seedIncomplete: true,
      ownInvoices: 0,
    });
    // Ready stays ready: a later call does nothing.
    expect(await advanceDemoSeed(member, deps)).toMatchObject({ state: 'ready', incomplete: true });
  });
});
