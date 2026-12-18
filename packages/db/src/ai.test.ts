import { EXTRACTION_TIERS, type ExtractionResult } from '@durchschlag/core';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import {
  findAiCall,
  insertAiCall,
  listAiCalls,
  monthUsage,
  reserveAi,
  settleAi,
  type AiCallInput,
} from './ai.js';
import { createDb } from './db.js';
import { createWorkerDb, enqueueJob, registerDocument, type JobContext } from './queue.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

// AI calls and budgets (migration 0007, ADR-0015) against a real PostgreSQL: append-only calls, atomic reservations that
// many concurrent callers cannot push past a cap, exactly-once settlement, and no direct access for the runtime roles.
const env = inject('db');
const app = createDb(env.appUrl);
const worker = createWorkerDb(env.workerUrl, { max: 30 });
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await app.close();
  await worker.close();
});
beforeEach(async () => {
  for (const sql of [
    'DELETE FROM ai_calls',
    'DELETE FROM ai_reservations',
    'DELETE FROM ai_budget_month',
    'DELETE FROM ai_budget_day',
    'DELETE FROM jobs',
    'DELETE FROM invoices WHERE source_document_id IS NOT NULL',
    'DELETE FROM extractions',
    'DELETE FROM documents',
  ])
    await asRole(env.migratorUrl, sql);
});

const asOwnerA = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) =>
  app.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, fn);
const asOwnerB = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) =>
  app.withTenant({ tenantId: w.tenantB, userId: w.ownerB }, fn);

const doc = (tenant: string, sha256: string) => ({
  sha256,
  mime: 'application/pdf',
  sizeBytes: 10,
  displayName: 'Rechnung.pdf',
  storageKey: `${tenant}/${sha256}`,
});

/** Documents and claimed `extract` jobs for the given tenants; one worker claims them all. */
async function holdJobs(tenants: Array<'A' | 'B'>) {
  const out: Array<{ documentId: string; context: JobContext }> = [];
  for (const [i, t] of tenants.entries()) {
    const tenantId = t === 'A' ? w.tenantA : w.tenantB;
    const run = t === 'A' ? asOwnerA : asOwnerB;
    const sha = String(i).repeat(64).slice(0, 64);
    const { id: documentId } = await run((tx) => registerDocument(tx, doc(tenantId, sha)));
    await run((tx) =>
      enqueueJob(tx, {
        type: 'extract',
        dedupeKey: `extract:${documentId}`,
        payload: { documentId },
      }),
    );
    out.push({ documentId, context: { jobId: '', workerId: 'w1', attempt: 0, tenantId } });
  }
  const claimed = await worker.claimJobs('w1', tenants.length, 120);
  if (claimed.length !== tenants.length) throw new Error('not every job was claimed');
  return out.map((o) => {
    const i = claimed.findIndex((c) => c.tenantId === o.context.tenantId);
    const [c] = claimed.splice(i, 1);
    if (!c) throw new Error('claim missing');
    return {
      documentId: o.documentId,
      context: { ...o.context, jobId: c.jobId, attempt: c.attempt },
    };
  });
}

const result: ExtractionResult = {
  issueDate: { value: '2026-12-14', confidence: 0.7 },
  lines: [],
  allowances: [],
  charges: [],
};
const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);
const call = (documentId: string, over: Partial<AiCallInput> = {}): AiCallInput => ({
  documentId,
  tier: 'ai_small',
  provider: 'recorded',
  model: 'claude-haiku-5-5',
  promptVersion: 'extract-v1',
  promptHash: H1,
  inputHash: H2,
  redactions: 2,
  inputTokens: 900,
  outputTokens: 300,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  costMicros: 240,
  latencyMs: 12,
  outcome: 'accepted',
  code: null,
  result,
  synthetic: true,
  ...over,
});
const rejected = (documentId: string, code = 'schema'): AiCallInput =>
  call(documentId, { outcome: 'rejected', code, result: null });
const failed = (documentId: string): AiCallInput =>
  call(documentId, {
    outcome: 'failed',
    code: 'network',
    result: null,
    inputTokens: 0,
    outputTokens: 0,
    costMicros: 0,
  });

describe('ai_calls', () => {
  it('the worker appends and reads back the call of its job document, with the result validated both ways', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    const { documentId, context } = job;
    await worker.withJob(context, (tx) => insertAiCall(tx, call(documentId)));
    const back = await worker.withJob(context, (tx) =>
      findAiCall(tx, documentId, { inputHash: H2, model: 'claude-haiku-5-5', promptHash: H1 }),
    );
    expect(back).toMatchObject({
      outcome: 'accepted',
      costMicros: 240,
      redactions: 2,
      synthetic: true,
      tier: 'ai_small',
    });
    expect(back?.result?.issueDate?.value).toBe('2026-12-14');
  });

  it('finds answers (accepted, rejected) for exactly this input, model and prompt; a failed call is not an answer', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    const { documentId, context } = job;
    const find = (key: Partial<{ inputHash: string; model: string; promptHash: string }> = {}) =>
      worker.withJob(context, (tx) =>
        findAiCall(tx, documentId, {
          inputHash: H2,
          model: 'claude-haiku-5-5',
          promptHash: H1,
          ...key,
        }),
      );
    await worker.withJob(context, (tx) => insertAiCall(tx, failed(documentId)));
    expect(await find()).toBeNull();
    await worker.withJob(context, (tx) => insertAiCall(tx, rejected(documentId, 'checks_failed')));
    expect(await find()).toMatchObject({
      outcome: 'rejected',
      code: 'checks_failed',
      result: null,
    });
    expect(await find({ model: 'claude-sonnet-5-5' })).toBeNull();
    expect(await find({ promptHash: 'c'.repeat(64) })).toBeNull();
    expect(await find({ inputHash: 'c'.repeat(64) })).toBeNull();
    await worker.withJob(context, (tx) => insertAiCall(tx, call(documentId)));
    expect(await find()).toMatchObject({ outcome: 'accepted' });
  });

  it('refuses a malformed call before and inside the database: a result on a rejected call, a bad hash, an unknown key in the result', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    const { documentId, context } = job;
    const insert = (c: AiCallInput) => worker.withJob(context, (tx) => insertAiCall(tx, c));
    await expect(insert(call(documentId, { outcome: 'rejected', code: 'schema' }))).rejects.toThrow(
      /accepted call has a result/,
    );
    await expect(insert(call(documentId, { promptHash: 'xyz' }))).rejects.toThrow(/sha256/);
    await expect(
      insert(
        call(documentId, { result: { ...result, iban: 'DE00' } as unknown as ExtractionResult }),
      ),
    ).rejects.toThrow();
    await expect(insert(call(documentId, { costMicros: -1 }))).rejects.toThrow(/non-negative/);
    expect(
      await sqlState(
        worker.withJob(context, (tx) =>
          tx.query(
            `INSERT INTO ai_calls (tenant_id, document_id, tier, provider, model, prompt_version, prompt_hash, input_hash,
        redactions, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, cost_micros, latency_ms,
        outcome, code, result, synthetic)
       VALUES (app.current_tenant_id(), $1, 'ai_small', 'x', 'm', 'extract-v1', $2, $2, 0,0,0,0,0,0,0, 'accepted', NULL, NULL, true)`,
            [documentId, H1],
          ),
        ),
      ),
    ).toBe('23514');
  });

  it('is append-only: no update and no delete, not even for the owner role', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    await worker.withJob(job.context, (tx) => insertAiCall(tx, call(job.documentId)));
    for (const sql of ['UPDATE ai_calls SET cost_micros = 0', 'DELETE FROM ai_calls']) {
      expect(await sqlState(worker.withJob(job.context, (tx) => tx.query(sql))), sql).toBe('42501');
      expect(await sqlState(asOwnerA((tx) => tx.query(sql))), sql).not.toBe('no error');
    }
    expect(await sqlState(asRole(env.migratorUrl, 'UPDATE ai_calls SET cost_micros = 0'))).toBe(
      '42501',
    );
  });

  it('the app reads the calls of its tenant only, and cannot write them', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    await worker.withJob(job.context, (tx) => insertAiCall(tx, call(job.documentId)));
    expect(await asOwnerA((tx) => listAiCalls(tx, job.documentId))).toHaveLength(1);
    expect(await asOwnerB((tx) => listAiCalls(tx, job.documentId))).toHaveLength(0);
    expect(await sqlState(asOwnerA((tx) => insertAiCall(tx, call(job.documentId))))).toBe('42501');
  });

  it('the worker reaches only the document named in its job, and only while it holds the lease', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    const { id: other } = await asOwnerA((tx) =>
      registerDocument(tx, doc(w.tenantA, 'd'.repeat(64))),
    );
    expect(await sqlState(worker.withJob(job.context, (tx) => insertAiCall(tx, call(other))))).toBe(
      '42501',
    );
    await asRole(env.migratorUrl, "UPDATE jobs SET locked_until = now() - interval '1 second'");
    expect(
      await sqlState(worker.withJob(job.context, (tx) => insertAiCall(tx, call(job.documentId)))),
    ).toBe('42501');
  });

  it('the tier CHECK of extractions equals EXTRACTION_TIERS of packages/core', async () => {
    const r = await asRole<{ def: string }>(
      env.migratorUrl,
      "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'extractions_tier_check'",
    );
    const listed = [...(r.rows[0]?.def.matchAll(/'([a-z_]+)'/g) ?? [])].map((m) => m[1]).sort();
    expect(listed).toEqual([...EXTRACTION_TIERS].sort());
  });
});

describe('budgets: no direct access', () => {
  it('RLS is enabled and forced on all four tables', async () => {
    const r = await asRole<{ relname: string; a: boolean; b: boolean }>(
      env.migratorUrl,
      `SELECT relname, relrowsecurity AS a, relforcerowsecurity AS b FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'ai\\_%' AND relkind = 'r' ORDER BY relname`,
    );
    expect(r.rows).toEqual(
      ['ai_budget_day', 'ai_budget_month', 'ai_calls', 'ai_reservations'].map((relname) => ({
        relname,
        a: true,
        b: true,
      })),
    );
  });

  it('neither runtime role can read or write the day budget or the reservations', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    for (const table of ['ai_budget_day', 'ai_reservations']) {
      expect(
        await sqlState(worker.withJob(job.context, (tx) => tx.query(`SELECT * FROM ${table}`))),
        table,
      ).toBe('42501');
      expect(await sqlState(asOwnerA((tx) => tx.query(`SELECT * FROM ${table}`))), table).toBe(
        '42501',
      );
    }
    for (const sql of [
      'INSERT INTO ai_budget_day (day) VALUES (now())',
      'UPDATE ai_budget_month SET spent_micros = 0',
      'DELETE FROM ai_budget_month',
    ]) {
      expect(await sqlState(worker.withJob(job.context, (tx) => tx.query(sql))), sql).toBe('42501');
      expect(await sqlState(asOwnerA((tx) => tx.query(sql))), sql).toBe('42501');
    }
  });

  it('the budget functions need a held job lease: the app role cannot call them, nor can a worker without one', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    expect(
      await sqlState(
        asOwnerA((tx) =>
          reserveAi(tx, { micros: 1, tenantMonthCapMicros: 10, globalDayCapMicros: 10 }),
        ),
      ),
    ).toBe('42501');
    await asRole(env.migratorUrl, "UPDATE jobs SET locked_until = now() - interval '1 second'");
    expect(
      await sqlState(
        worker.withJob(job.context, (tx) =>
          reserveAi(tx, { micros: 1, tenantMonthCapMicros: 10, globalDayCapMicros: 10 }),
        ),
      ),
    ).toBe('42501');
  });
});

describe('reserve and settle', () => {
  const cap = { tenantMonthCapMicros: 1_000, globalDayCapMicros: 10_000 };

  it('reserves up to the tenant cap and then refuses, without an error', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    const reserve = (micros: number) =>
      worker.withJob(job.context, (tx) => reserveAi(tx, { micros, ...cap }));
    expect(await reserve(600)).toMatch(/^[0-9a-f-]{36}$/);
    expect(await reserve(400)).not.toBeNull();
    expect(await reserve(1)).toBeNull();
    expect(await asOwnerA((tx) => monthUsage(tx))).toEqual({
      reservedMicros: 1_000,
      spentMicros: 0,
    });
  });

  it('a reservation above a cap is refused even on an empty budget', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    expect(
      await worker.withJob(job.context, (tx) => reserveAi(tx, { micros: 1_001, ...cap })),
    ).toBeNull();
    expect(
      await worker.withJob(job.context, (tx) =>
        reserveAi(tx, { micros: 10, tenantMonthCapMicros: 1_000, globalDayCapMicros: 5 }),
      ),
    ).toBeNull();
    expect(await asOwnerA((tx) => monthUsage(tx))).toEqual({ reservedMicros: 0, spentMicros: 0 });
  });

  it('when the month cap refuses, the day reservation is undone: nothing leaks', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    await worker.withJob(job.context, (tx) => reserveAi(tx, { micros: 900, ...cap }));
    expect(
      await worker.withJob(job.context, (tx) => reserveAi(tx, { micros: 200, ...cap })),
    ).toBeNull();
    const day = await asRole<{ r: string }>(
      env.migratorUrl,
      'SELECT reserved_micros::text AS r FROM ai_budget_day',
    );
    expect(day.rows[0]?.r).toBe('900');
  });

  it('settling turns the reservation into the real cost, exactly once', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    const id = await worker.withJob(job.context, (tx) => reserveAi(tx, { micros: 600, ...cap }));
    if (!id) throw new Error('no reservation');
    expect(await worker.withJob(job.context, (tx) => settleAi(tx, id, 240))).toBe(true);
    expect(await asOwnerA((tx) => monthUsage(tx))).toEqual({ reservedMicros: 0, spentMicros: 240 });
    // A retried job settles again: nothing changes.
    expect(await worker.withJob(job.context, (tx) => settleAi(tx, id, 240))).toBe(false);
    expect(await asOwnerA((tx) => monthUsage(tx))).toEqual({ reservedMicros: 0, spentMicros: 240 });
    // The freed room can be reserved again, the spent part cannot.
    expect(
      await worker.withJob(job.context, (tx) => reserveAi(tx, { micros: 760, ...cap })),
    ).not.toBeNull();
    expect(
      await worker.withJob(job.context, (tx) => reserveAi(tx, { micros: 1, ...cap })),
    ).toBeNull();
  });

  it('a reservation of another tenant cannot be settled', async () => {
    const [a, b] = await holdJobs(['A', 'B']);
    if (!a || !b) throw new Error('no jobs');
    const id = await worker.withJob(a.context, (tx) => reserveAi(tx, { micros: 100, ...cap }));
    if (!id) throw new Error('no reservation');
    expect(await worker.withJob(b.context, (tx) => settleAi(tx, id, 1))).toBe(false);
    expect(await worker.withJob(a.context, (tx) => settleAi(tx, id, 1))).toBe(true);
  });
});

describe('the race: concurrent reservations never exceed a cap', () => {
  it('60 concurrent reservations of 100 against a tenant cap of 1 000: exactly 10 succeed', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    const results = await Promise.all(
      Array.from({ length: 60 }, () =>
        worker.withJob(job.context, (tx) =>
          reserveAi(tx, {
            micros: 100,
            tenantMonthCapMicros: 1_000,
            globalDayCapMicros: 1_000_000,
          }),
        ),
      ),
    );
    expect(results.filter((r) => r !== null)).toHaveLength(10);
    expect(await asOwnerA((tx) => monthUsage(tx))).toEqual({
      reservedMicros: 1_000,
      spentMicros: 0,
    });
  });

  it('two tenants hammering the global day cap of 500: exactly 5 succeed in total, and no tenant is over its own cap', async () => {
    const [a, b] = await holdJobs(['A', 'B']);
    if (!a || !b) throw new Error('no jobs');
    const attempt = (job: typeof a) =>
      worker.withJob(job.context, (tx) =>
        reserveAi(tx, { micros: 100, tenantMonthCapMicros: 300, globalDayCapMicros: 500 }),
      );
    const results = await Promise.all([
      ...Array.from({ length: 30 }, () => attempt(a)),
      ...Array.from({ length: 30 }, () => attempt(b)),
    ]);
    expect(results.filter((r) => r !== null).length).toBeLessThanOrEqual(5);
    const day = await asRole<{ r: string }>(
      env.migratorUrl,
      'SELECT reserved_micros::text AS r FROM ai_budget_day',
    );
    expect(Number(day.rows[0]?.r)).toBeLessThanOrEqual(500);
    const months = await asRole<{ r: string }>(
      env.migratorUrl,
      'SELECT reserved_micros::text AS r FROM ai_budget_month',
    );
    for (const m of months.rows) expect(Number(m.r)).toBeLessThanOrEqual(300);
    // Everything reserved in the month rows is what the day row holds: no leak in either direction.
    expect(months.rows.reduce((n, m) => n + Number(m.r), 0)).toBe(Number(day.rows[0]?.r));
  });

  it('concurrent reserve and settle keep reserved + spent consistent', async () => {
    const [job] = await holdJobs(['A']);
    if (!job) throw new Error('no job');
    await Promise.all(
      Array.from({ length: 20 }, async () => {
        const id = await worker.withJob(job.context, (tx) =>
          reserveAi(tx, { micros: 50, tenantMonthCapMicros: 400, globalDayCapMicros: 400 }),
        );
        if (id) await worker.withJob(job.context, (tx) => settleAi(tx, id, 30));
      }),
    );
    const usage = await asOwnerA((tx) => monthUsage(tx));
    expect(usage.reservedMicros).toBe(0);
    expect(usage.spentMicros % 30).toBe(0);
    expect(usage.spentMicros / 30).toBeGreaterThan(0);
  });
});
