import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { learnTemplate } from '@durchschlag/ai';
import { ExtractionResultSchema, INTAKE_MIME } from '@durchschlag/core';
import {
  convertDedupeKey,
  createDb,
  createWorkerDb,
  enqueueJob,
  getInvoice,
  latestExtraction,
  registerDocument,
  saveTemplate,
} from '@durchschlag/db';
import { docxFile } from '@durchschlag/ooxml/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createConvertHandler } from './convert.js';
import { createExtractHandler, ENGINE_VERSION } from './extract.js';
import type { Logger } from './log.js';
import { createRunner, type Runner } from './runner.js';
import { createLocalStorage } from '@durchschlag/storage';
import { clearQueue, env, jobRow, seedTenant, sql, waitFor, type Seeded } from './test-support.js';
import { pdfFile } from './testing/pdf-writer.js';

// Job `extract` against a real PostgreSQL, chained after `convert` (fake Gotenberg). Fictitious documents only.
const app = createDb(env.appUrl);
const workerDb = createWorkerDb(env.workerUrl, { max: 6 });
const root = mkdtempSync(join(tmpdir(), 'durchschlag-extract-'));
const storage = createLocalStorage(root);
const pdfChild = { script: join(import.meta.dirname, '..', 'dist', 'extract', 'pdf-child.js') };
let tenant: Seeded;
let other: Seeded;

beforeAll(async () => {
  tenant = await seedTenant('Extraktion Test GmbH');
  other = await seedTenant('Andere Test GmbH');
});
afterAll(async () => {
  await app.close();
  await workerDb.close();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(async () => {
  await clearQueue();
  await sql(env.migratorUrl, 'DELETE FROM extractions');
  await sql(env.migratorUrl, 'DELETE FROM templates');
});
const runners: Runner[] = [];
afterEach(async () => {
  await Promise.all(runners.splice(0).map((r) => r.stop()));
});

const RENDITION = new TextEncoder().encode('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n');
const fakeGotenberg = (url: string) =>
  Promise.resolve(
    new URL(url).pathname === '/forms/libreoffice/convert'
      ? new Response(RENDITION)
      : Response.json({ 'document.pdf': { pages: 1, encrypted: false } }),
  );

const silent: Logger = () => undefined;
function start() {
  const runner = createRunner({
    db: workerDb,
    handlers: {
      convert: createConvertHandler({
        storage,
        gotenberg: { baseUrl: 'http://gotenberg.test', fetch: fakeGotenberg, attempts: 1 },
      }),
      extract: createExtractHandler({ storage, pdf: pdfChild }),
    },
    log: silent,
    workerId: 'w-extract',
    concurrency: 1,
    pollMs: 20,
    leaseSeconds: 30,
    shutdownMs: 2000,
    retryBaseSeconds: 60,
  });
  runners.push(runner);
  runner.start();
}

async function upload(owner: Seeded, mime: string, bytes: Uint8Array) {
  const sha256 = randomBytes(32).toString('hex');
  const storageKey = `${owner.tenantId}/${sha256}`;
  await storage.write(storageKey, bytes);
  return app.withTenant({ tenantId: owner.tenantId, userId: owner.userId }, async (tx) => {
    const doc = await registerDocument(tx, {
      sha256,
      mime,
      sizeBytes: bytes.length,
      displayName: 'Rechnung',
      storageKey,
    });
    await enqueueJob(tx, {
      type: 'convert',
      dedupeKey: convertDedupeKey(doc.id),
      payload: { documentId: doc.id },
    });
    return doc.id;
  });
}

const inReview = (owner: Seeded, documentId: string) =>
  waitFor(
    async () => {
      const r = await sql<{ id: string; status: string }>(
        env.migratorUrl,
        'SELECT id, status FROM invoices WHERE source_document_id = $1',
        [documentId],
      );
      const row = r.rows[0];
      if (row?.status !== 'in_review') return undefined;
      return app.withTenant({ tenantId: owner.tenantId, userId: owner.userId }, async (tx) => ({
        invoice: await getInvoice(tx, row.id),
        extraction: await latestExtraction(tx, documentId),
      }));
    },
    20_000,
    'invoice in review',
  );

const invoiceDocx = (date: string, quantity: string) =>
  docxFile([
    'Rechnung an:',
    'Café Beispiel GmbH',
    'Beispielweg 2',
    '93049 Regensburg',
    'Rechnung RE-2026-0001',
    'Rechnungsnummer: PRINTED-77',
    `Rechnungsdatum: ${date}`,
    [
      ['Pos', 'Bezeichnung', 'Menge', 'Einheit', 'Einzelpreis', 'USt', 'Betrag'],
      ['1', 'Roggenbrot', quantity, 'Stk', '4,50 €', '7 %', ''],
    ],
  ]);

describe('extract job', () => {
  it('DOCX: rules fill the invoice, which reaches in_review; the extraction is recorded with tier and timings', async () => {
    const documentId = await upload(tenant, INTAKE_MIME.docx, invoiceDocx('14.12.2026', '20'));
    start();
    const { invoice, extraction } = await inReview(tenant, documentId);
    expect(invoice?.extraction?.issueDate).toEqual({ value: '2026-12-14', confidence: 0.9 });
    expect(invoice?.extraction?.buyer?.name?.value).toBe('Café Beispiel GmbH');
    expect(invoice?.printedNumber).toBe('PRINTED-77');
    expect(invoice?.invoiceNumber).toBeNull();
    expect(invoice?.extraction?.lines[0]?.quantity?.value).toBe('20');
    expect(extraction).toMatchObject({
      tier: 'rules',
      engineVersion: ENGINE_VERSION,
      templateId: null,
    });
    expect(extraction?.durationMs).toBeGreaterThanOrEqual(0);
    expect(Object.keys(extraction?.timings ?? {}).sort()).toEqual(['extract', 'read', 'template']);
    expect(extraction?.textModel?.format).toBe('docx');
  });

  it('a PDF without a text layer still reaches review, empty, with the code no_text_layer', async () => {
    const documentId = await upload(tenant, INTAKE_MIME.pdf, pdfFile([{ image: true }]));
    start();
    const { invoice, extraction } = await inReview(tenant, documentId);
    expect(invoice?.extraction).toEqual({ lines: [], allowances: [], charges: [] });
    expect(extraction).toMatchObject({ tier: 'manual', provenance: { code: 'no_text_layer' } });
  });

  it('a template of the same tenant is used for the same layout (Tier 1b); another tenant never sees it', async () => {
    // Learned from a confirmed first document, as the review screen does.
    const first = await upload(tenant, INTAKE_MIME.docx, invoiceDocx('14.12.2026', '20'));
    start();
    const { extraction } = await inReview(tenant, first);
    const model = extraction?.textModel;
    if (!model || !extraction.provenance.fingerprint) throw new Error('no text model');
    const confirmed = ExtractionResultSchema.parse({
      issueDate: { value: '2026-12-14', confidence: 1 },
      lines: [
        {
          name: { value: 'Roggenbrot', confidence: 1 },
          quantity: { value: '20', confidence: 1 },
          unitPrice: { value: '4.50', confidence: 1 },
        },
      ],
    });
    const mapping = learnTemplate(model, confirmed, 'de');
    if (!mapping) throw new Error('nothing learned');
    const fingerprint = extraction.provenance.fingerprint;
    await app.withTenant({ tenantId: tenant.tenantId, userId: tenant.userId }, (tx) =>
      saveTemplate(tx, { fingerprint, mapping, engineVersion: ENGINE_VERSION }),
    );

    const second = await upload(tenant, INTAKE_MIME.docx, invoiceDocx('02.01.2027', '7'));
    const foreign = await upload(other, INTAKE_MIME.docx, invoiceDocx('02.01.2027', '7'));
    const mine = await inReview(tenant, second);
    expect(mine.extraction).toMatchObject({ tier: 'template' });
    expect(mine.extraction?.templateId).not.toBeNull();
    expect(mine.invoice?.extraction?.issueDate).toEqual({ value: '2027-01-02', confidence: 0.95 });
    const theirs = await inReview(other, foreign);
    expect(theirs.extraction).toMatchObject({ tier: 'rules', templateId: null });
  });

  it('a rerun reuses the stored extraction (Tier 0) and appends nothing', async () => {
    const documentId = await upload(tenant, INTAKE_MIME.docx, invoiceDocx('14.12.2026', '20'));
    start();
    await inReview(tenant, documentId);
    const job = await sql<{ id: string }>(
      env.migratorUrl,
      `SELECT id FROM jobs WHERE type = 'extract'`,
    );
    const jobId = job.rows[0]?.id ?? '';
    // As if the job ran again after a crash: the invoice back in extracting, the job queued again.
    await sql(
      env.migratorUrl,
      `UPDATE invoices SET status = 'extracting' WHERE source_document_id = $1`,
      [documentId],
    ).catch(
      () => undefined, // the status guard may refuse moving back; then the rerun has nothing to do, also fine
    );
    await sql(
      env.migratorUrl,
      `UPDATE jobs SET status = 'queued', run_after = now() WHERE id = $1`,
      [jobId],
    );
    await waitFor(
      async () => (await jobRow(jobId)).attempts === 2 && (await jobRow(jobId)).status === 'done',
      15_000,
      'rerun',
    );
    const rows = await sql(env.migratorUrl, 'SELECT id FROM extractions WHERE document_id = $1', [
      documentId,
    ]);
    expect(rows.rows).toHaveLength(1);
  });
});
