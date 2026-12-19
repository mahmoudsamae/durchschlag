import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { INTAKE_LIMITS, INTAKE_MIME } from '@durchschlag/core';
import {
  convertDedupeKey,
  createDb,
  createWorkerDb,
  enqueueJob,
  getInvoice,
  registerDocument,
} from '@durchschlag/db';
import type { HttpOptions } from '@durchschlag/einvoice';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createConvertHandler } from './convert.js';
import type { Logger } from './log.js';
import { createRunner, type Runner } from './runner.js';
import { createLocalStorage, keyPath } from '@durchschlag/storage';
import { clearQueue, env, jobRow, seedTenant, sql, waitFor, type Seeded } from './test-support.js';

// Job `convert` against a real PostgreSQL and a fake Gotenberg (the real one: convert.services.test.ts).
const app = createDb(env.appUrl);
const workerDb = createWorkerDb(env.workerUrl, { max: 6 });
const root = mkdtempSync(join(tmpdir(), 'durchschlag-convert-'));
const storage = createLocalStorage(root);
let tenant: Seeded;
const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n');

beforeAll(async () => {
  tenant = await seedTenant('Konvertier Test GmbH');
});
afterAll(async () => {
  await app.close();
  await workerDb.close();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(clearQueue);
const runners: Runner[] = [];
afterEach(async () => {
  await Promise.all(runners.splice(0).map((r) => r.stop()));
});

interface Fake {
  pages?: number;
  encrypted?: boolean;
  convertStatus?: number;
}
function fakeGotenberg(fake: Fake = {}) {
  const calls: string[] = [];
  const fetch: NonNullable<HttpOptions['fetch']> = (url) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/forms/libreoffice/convert') {
      const status = fake.convertStatus ?? 200;
      return Promise.resolve(status === 200 ? new Response(PDF) : new Response('no', { status }));
    }
    return Promise.resolve(
      Response.json({
        'document.pdf': { pages: fake.pages ?? 1, encrypted: fake.encrypted ?? false },
      }),
    );
  };
  return { fetch, calls };
}

/** Stores bytes like the web app does and enqueues the convert job. */
async function upload(mime: string, bytes = randomBytes(64)) {
  const sha256 = randomBytes(32).toString('hex');
  const storageKey = `${tenant.tenantId}/${sha256}`;
  await storage.write(storageKey, bytes);
  return app.withTenant({ tenantId: tenant.tenantId, userId: tenant.userId }, async (tx) => {
    const doc = await registerDocument(tx, {
      sha256,
      mime,
      sizeBytes: bytes.length,
      displayName: 'Rechnung',
      storageKey,
    });
    const job = await enqueueJob(tx, {
      type: 'convert',
      dedupeKey: convertDedupeKey(doc.id),
      payload: { documentId: doc.id },
      maxAttempts: 3,
    });
    return { documentId: doc.id, jobId: job.id, storageKey };
  });
}

const silent: Logger = () => undefined;
function start(fetch: NonNullable<HttpOptions['fetch']>) {
  const runner = createRunner({
    db: workerDb,
    handlers: {
      convert: createConvertHandler({
        storage,
        gotenberg: { baseUrl: 'http://gotenberg.test', fetch, attempts: 1 },
      }),
    },
    log: silent,
    workerId: 'w-convert',
    concurrency: 1,
    pollMs: 20,
    leaseSeconds: 30,
    shutdownMs: 2000,
    retryBaseSeconds: 60,
  });
  runners.push(runner);
  runner.start();
  return runner;
}
const settled = (id: string) =>
  waitFor(
    async () => {
      const row = await jobRow(id);
      return ['done', 'failed', 'dead'].includes(row.status) ? row : undefined;
    },
    15_000,
    'job settled',
  );
const invoiceOf = async (documentId: string) =>
  (
    await sql<{ id: string; status: string }>(
      env.migratorUrl,
      'SELECT id, status FROM invoices WHERE source_document_id = $1',
      [documentId],
    )
  ).rows;

describe('convert job', () => {
  it('DOCX: converts, stores the rendition, creates the invoice in extracting and enqueues its extract job', async () => {
    const { fetch, calls } = fakeGotenberg({ pages: 2 });
    const { documentId, jobId, storageKey } = await upload(INTAKE_MIME.docx);
    start(fetch);
    expect(await settled(jobId)).toMatchObject({ status: 'done', attempts: 1 });
    expect(calls).toEqual(['/forms/libreoffice/convert', '/forms/pdf/info']);
    expect(existsSync(keyPath(root, `${storageKey}.pdf`))).toBe(true);

    const [row] = await invoiceOf(documentId);
    const invoice = await app.withTenant(
      { tenantId: tenant.tenantId, userId: tenant.userId },
      (tx) => getInvoice(tx, row?.id ?? ''),
    );
    expect(invoice).toMatchObject({
      status: 'extracting',
      draft: null,
      sourceDocumentId: documentId,
    });
    expect(invoice?.extraction).toEqual({ lines: [], allowances: [], charges: [] });
    // This runner has no extract handler; the job's existence is what counts here (extract.test.ts runs it).
    const extract = await sql<{ type: string; payload: unknown }>(
      env.migratorUrl,
      `SELECT type, payload FROM jobs WHERE type = 'extract'`,
    );
    expect(extract.rows).toEqual([{ type: 'extract', payload: { documentId } }]);
  });

  it('PDF: passes through, only the page count is asked', async () => {
    const { fetch, calls } = fakeGotenberg();
    const { documentId, jobId, storageKey } = await upload(INTAKE_MIME.pdf, Buffer.from(PDF));
    start(fetch);
    expect(await settled(jobId)).toMatchObject({ status: 'done' });
    expect(calls).toEqual(['/forms/pdf/info']);
    expect(existsSync(keyPath(root, `${storageKey}.pdf`))).toBe(false);
    expect((await invoiceOf(documentId))[0]?.status).toBe('extracting');
  });

  it('a rerun (at least once delivery) reuses the rendition and keeps one invoice', async () => {
    const first = fakeGotenberg();
    const { documentId, jobId } = await upload(INTAKE_MIME.xlsx);
    const runner = start(first.fetch);
    await settled(jobId);
    await runner.stop();
    await sql(
      env.migratorUrl,
      `UPDATE jobs SET status = 'queued', run_after = now() WHERE id = $1`,
      [jobId],
    );

    const second = fakeGotenberg();
    start(second.fetch);
    await waitFor(
      async () => (await jobRow(jobId)).attempts === 2 && (await jobRow(jobId)).status === 'done',
      15_000,
      'rerun',
    );
    expect(second.calls).toEqual(['/forms/pdf/info']); // no second conversion
    expect(await invoiceOf(documentId)).toHaveLength(1);
    const extract = await sql(env.migratorUrl, `SELECT id FROM jobs WHERE type = 'extract'`);
    expect(extract.rows).toHaveLength(1); // enqueued once
  });

  it('more pages than the limit: dead with pdf_too_many_pages, no invoice', async () => {
    const { fetch } = fakeGotenberg({ pages: INTAKE_LIMITS.maxPdfPages + 1 });
    const { documentId, jobId } = await upload(INTAKE_MIME.pdf, Buffer.from(PDF));
    start(fetch);
    expect(await settled(jobId)).toMatchObject({
      status: 'dead',
      last_error: 'pdf_too_many_pages',
    });
    expect(await invoiceOf(documentId)).toHaveLength(0);
  });

  it('the converter refuses the file (4xx): dead with convert_failed', async () => {
    const { fetch } = fakeGotenberg({ convertStatus: 400 });
    const { jobId } = await upload(INTAKE_MIME.docx);
    start(fetch);
    expect(await settled(jobId)).toMatchObject({ status: 'dead', last_error: 'convert_failed' });
  });

  it('the converter is down (5xx): failed with a retry scheduled', async () => {
    const { fetch } = fakeGotenberg({ convertStatus: 503 });
    const { jobId } = await upload(INTAKE_MIME.docx);
    start(fetch);
    expect(await settled(jobId)).toMatchObject({
      status: 'failed',
      last_error: 'converter_unavailable',
    });
  });

  it('encrypted according to the converter: dead with pdf_encrypted', async () => {
    const { fetch } = fakeGotenberg({ encrypted: true });
    const { jobId } = await upload(INTAKE_MIME.pdf, Buffer.from(PDF));
    start(fetch);
    expect(await settled(jobId)).toMatchObject({ status: 'dead', last_error: 'pdf_encrypted' });
  });
});
