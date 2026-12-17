import { EMPTY_PRINTED_TOTALS, type ExtractionProvenance } from '@durchschlag/core';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { createDb } from './db.js';
import {
  enqueueExtract,
  findTemplate,
  insertExtraction,
  latestExtraction,
  saveTemplate,
} from './extraction.js';
import { createWorkerDb, enqueueJob, registerDocument, type JobContext } from './queue.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

// Extractions and templates (migration 0006, ADR-0014) against a real PostgreSQL.
const env = inject('db');
const app = createDb(env.appUrl);
const worker = createWorkerDb(env.workerUrl);
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await app.close();
  await worker.close();
});
beforeEach(async () => {
  await asRole(env.migratorUrl, 'DELETE FROM extractions');
  await asRole(env.migratorUrl, 'DELETE FROM templates');
  await asRole(env.migratorUrl, 'DELETE FROM jobs');
  await asRole(env.migratorUrl, 'DELETE FROM invoices WHERE source_document_id IS NOT NULL');
  await asRole(env.migratorUrl, 'DELETE FROM documents');
});

const asOwnerA = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) =>
  app.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, fn);
const asOwnerB = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) =>
  app.withTenant({ tenantId: w.tenantB, userId: w.ownerB }, fn);

const SHA = 'c'.repeat(64);
const FP = 'f'.repeat(64);
const doc = (tenant: string, sha256 = SHA) => ({
  sha256,
  mime: 'application/pdf',
  sizeBytes: 10,
  displayName: 'Rechnung.pdf',
  storageKey: `${tenant}/${sha256}`,
});

const provenance: ExtractionProvenance = {
  tier: 'rules',
  fields: { issueDate: { source: 'rule', reasons: ['label_and_format'] } },
  printed: EMPTY_PRINTED_TOTALS,
  fingerprint: FP,
  code: null,
};
const extraction = (documentId: string) => ({
  documentId,
  tier: 'rules' as const,
  result: {
    issueDate: { value: '2026-12-14', confidence: 0.9 },
    lines: [],
    allowances: [],
    charges: [],
  },
  provenance,
  textModel: {
    format: 'pdf' as const,
    items: [{ kind: 'block' as const, text: 'Rechnungsdatum: 14.12.2026' }],
  },
  engineVersion: 'rules-1',
  templateId: null,
  durationMs: 12,
  timings: { read: 10, rules: 2 },
});

/** A document of tenant A and a claimed job of `type` naming it; returns the worker context. */
async function holdJob(type: 'convert' | 'extract' | 'noop' = 'extract') {
  const { id: documentId } = await asOwnerA((tx) => registerDocument(tx, doc(w.tenantA)));
  await asOwnerA((tx) =>
    enqueueJob(tx, { type, dedupeKey: `${type}:${documentId}`, payload: { documentId } }),
  );
  const [c] = await worker.claimJobs('w1', 1, 60);
  if (!c) throw new Error('nothing claimed');
  const context: JobContext = {
    jobId: c.jobId,
    workerId: 'w1',
    attempt: c.attempt,
    tenantId: w.tenantA,
  };
  return { documentId, context };
}

describe('extractions', () => {
  it('the worker appends and reads back the extraction of its job document, validated both ways', async () => {
    const { documentId, context } = await holdJob();
    await worker.withJob(context, (tx) => insertExtraction(tx, extraction(documentId)));
    const back = await worker.withJob(context, (tx) => latestExtraction(tx, documentId));
    expect(back?.result.issueDate?.value).toBe('2026-12-14');
    expect(back?.timings).toEqual({ read: 10, rules: 2 });
    expect(back?.textModel?.items).toHaveLength(1);
  });

  it('the app reads the extractions of its tenant only, and cannot write them', async () => {
    const { documentId, context } = await holdJob();
    await worker.withJob(context, (tx) => insertExtraction(tx, extraction(documentId)));
    expect(
      (await asOwnerA((tx) => latestExtraction(tx, documentId, { withTextModel: false })))
        ?.textModel,
    ).toBeNull();
    expect(await asOwnerB((tx) => latestExtraction(tx, documentId))).toBeNull();
    expect(await sqlState(asOwnerA((tx) => insertExtraction(tx, extraction(documentId))))).toBe(
      '42501',
    );
  });

  it('is append-only: no update and no delete, not even for the owner role', async () => {
    const { documentId, context } = await holdJob();
    await worker.withJob(context, (tx) => insertExtraction(tx, extraction(documentId)));
    for (const sql of [`UPDATE extractions SET tier = 'manual'`, 'DELETE FROM extractions']) {
      expect(await sqlState(worker.withJob(context, (tx) => tx.query(sql))), sql).toBe('42501');
      expect(await sqlState(asOwnerA((tx) => tx.query(sql))), sql).not.toBe('no error');
    }
    expect(await sqlState(asRole(env.migratorUrl, `UPDATE extractions SET tier = 'manual'`))).toBe(
      '42501',
    );
  });

  it('the worker reaches only the document named in its job, and only while it holds the lease', async () => {
    const { documentId, context } = await holdJob();
    const { id: other } = await asOwnerA((tx) =>
      registerDocument(tx, doc(w.tenantA, 'd'.repeat(64))),
    );
    expect(
      await sqlState(worker.withJob(context, (tx) => insertExtraction(tx, extraction(other)))),
    ).toBe('42501');
    await asRole(env.migratorUrl, "UPDATE jobs SET locked_until = now() - interval '1 second'");
    expect(
      await sqlState(worker.withJob(context, (tx) => insertExtraction(tx, extraction(documentId)))),
    ).toBe('42501');
  });
});

describe('templates', () => {
  it('saving twice is idempotent and replaces the mapping', async () => {
    const first = await asOwnerA((tx) =>
      saveTemplate(tx, { fingerprint: FP, mapping: { version: 1 }, engineVersion: 'rules-1' }),
    );
    const second = await asOwnerA((tx) =>
      saveTemplate(tx, {
        fingerprint: FP,
        mapping: { version: 1, scalars: {} },
        engineVersion: 'rules-1',
      }),
    );
    expect(first.created).toBe(true);
    expect(second).toEqual({ id: first.id, created: false });
    expect((await asOwnerA((tx) => findTemplate(tx, FP)))?.mapping).toEqual({
      version: 1,
      scalars: {},
    });
  });

  it('is tenant scoped: B neither sees nor overwrites the template of A, and has its own', async () => {
    await asOwnerA((tx) =>
      saveTemplate(tx, { fingerprint: FP, mapping: { a: 1 }, engineVersion: 'rules-1' }),
    );
    expect(await asOwnerB((tx) => findTemplate(tx, FP))).toBeNull();
    await asOwnerB((tx) =>
      saveTemplate(tx, { fingerprint: FP, mapping: { b: 1 }, engineVersion: 'rules-1' }),
    );
    expect((await asOwnerA((tx) => findTemplate(tx, FP)))?.mapping).toEqual({ a: 1 });
  });

  it('the worker reads the templates of its job tenant, read only', async () => {
    await asOwnerA((tx) =>
      saveTemplate(tx, { fingerprint: FP, mapping: { a: 1 }, engineVersion: 'rules-1' }),
    );
    await asOwnerB((tx) =>
      saveTemplate(tx, {
        fingerprint: 'e'.repeat(64),
        mapping: { b: 1 },
        engineVersion: 'rules-1',
      }),
    );
    const { context } = await holdJob();
    expect(await worker.withJob(context, (tx) => findTemplate(tx, FP))).not.toBeNull();
    expect(await worker.withJob(context, (tx) => findTemplate(tx, 'e'.repeat(64)))).toBeNull();
    expect(await sqlState(worker.withJob(context, (tx) => tx.query('DELETE FROM templates')))).toBe(
      '42501',
    );
    expect(
      await asRole(env.workerUrl, 'SELECT count(*) FROM templates').then((r) => r.rows[0]),
    ).toEqual({ count: '0' });
  });
});

describe('app.enqueue_extract', () => {
  it('a held convert job enqueues the extract job of its document once, with its trace id', async () => {
    const { documentId, context } = await holdJob('convert');
    const a = await worker.withJob(context, (tx) => enqueueExtract(tx));
    const b = await worker.withJob(context, (tx) => enqueueExtract(tx));
    expect(b).toBe(a);
    const rows = await asRole<{ type: string; payload: unknown; same_trace: boolean }>(
      env.migratorUrl,
      `SELECT e.type, e.payload, e.trace_id = c.trace_id AS same_trace
         FROM jobs e JOIN jobs c ON c.type = 'convert' WHERE e.id = $1`,
      [a],
    );
    expect(rows.rows).toEqual([{ type: 'extract', payload: { documentId }, same_trace: true }]);
  });

  it('refuses without a held convert lease: other job types, no context, the app role', async () => {
    const { context } = await holdJob('extract');
    expect(await sqlState(worker.withJob(context, (tx) => enqueueExtract(tx)))).toBe('42501');
    expect(await sqlState(asRole(env.workerUrl, 'SELECT app.enqueue_extract()'))).toBe('42501');
    expect(await sqlState(asOwnerA((tx) => enqueueExtract(tx)))).toBe('42501');
  });
});
