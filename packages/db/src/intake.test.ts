import { randomUUID } from 'node:crypto';

import { ExtractionResultSchema, transition, type InvoiceState } from '@durchschlag/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { inject } from 'vitest';

import { createDb, type Tx } from './db.js';
import {
  convertDedupeKey,
  createIntakeInvoice,
  getIntakeStatus,
  readDocument,
  setInvoiceStatus,
} from './intake.js';
import { getInvoice } from './invoices.js';
import { createWorkerDb, enqueueJob, registerDocument, type JobContext } from './queue.js';
import { DEMO_TENANT_ID, DEMO_USER_ID, seedDemo } from './seed-demo.js';
import { asRole, sampleDraft, seedWorld, sqlState, type World } from './test-support/seed.js';

// Intake (ADR-0013, migration 0005) against a real PostgreSQL: the worker creates and advances exactly the invoice
// of the document named in the job it holds; an uploaded invoice has no draft until it is reviewed.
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
  await asRole(env.migratorUrl, 'DELETE FROM jobs');
  await asRole(env.migratorUrl, 'DELETE FROM invoices WHERE source_document_id IS NOT NULL');
  await asRole(env.migratorUrl, 'DELETE FROM documents');
});

const asOwnerA = <T>(fn: (tx: Tx) => Promise<T>) =>
  app.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, fn);
const asOwnerB = <T>(fn: (tx: Tx) => Promise<T>) =>
  app.withTenant({ tenantId: w.tenantB, userId: w.ownerB }, fn);

const EMPTY = ExtractionResultSchema.parse({ lines: [] });

const doc = (tenant: string, sha = randomUUID().replaceAll('-', '').padEnd(64, '0')) => ({
  sha256: sha,
  mime: 'application/pdf',
  sizeBytes: 100,
  displayName: 'Rechnung.pdf',
  storageKey: `${tenant}/${sha}`,
});

/** Tenant A uploads a document and enqueues its convert job; the worker claims it. */
async function uploadAndClaim(): Promise<{ documentId: string; context: JobContext }> {
  const { documentId } = await asOwnerA(async (tx) => {
    const d = await registerDocument(tx, doc(w.tenantA));
    await enqueueJob(tx, {
      type: 'convert',
      dedupeKey: convertDedupeKey(d.id),
      payload: { documentId: d.id },
    });
    return { documentId: d.id };
  });
  const [claimed] = await worker.claimJobs('w1', 1, 60);
  if (!claimed) throw new Error('nothing claimed');
  return {
    documentId,
    context: {
      jobId: claimed.jobId,
      workerId: 'w1',
      attempt: claimed.attempt,
      tenantId: claimed.tenantId,
    },
  };
}

/** The path to review for an invoice without AI extraction (Tier 4, manual entry), computed by core. */
function pathToReview(): InvoiceState[] {
  const states: InvoiceState[] = ['uploaded'];
  for (const type of ['start_extraction', 'extraction_succeeded', 'start_review'] as const) {
    const next = transition(states[states.length - 1] ?? 'uploaded', { type });
    if (!next.ok) throw new Error('core refused the intake path');
    states.push(next.value);
  }
  return states;
}

describe('worker creates the invoice of its document', () => {
  it('creates it once (idempotent), walks it to in_review, and the app reads it with draft null', async () => {
    const { documentId, context } = await uploadAndClaim();
    const invoiceId = await worker.withJob(context, async (tx) => {
      expect((await readDocument(tx, documentId))?.id).toBe(documentId);
      const first = await createIntakeInvoice(tx, { documentId, extraction: EMPTY });
      const again = await createIntakeInvoice(tx, { documentId, extraction: EMPTY });
      expect(first.created).toBe(true);
      expect(again).toEqual({ id: first.id, status: 'uploaded', created: false });
      const path = pathToReview();
      for (let i = 1; i < path.length; i++) {
        expect(
          await setInvoiceStatus(tx, first.id, path[i - 1] ?? 'uploaded', path[i] ?? 'uploaded'),
        ).toBe(true);
      }
      // A repeated run finds the status moved already: compare-and-set refuses.
      expect(await setInvoiceStatus(tx, first.id, 'uploaded', 'extracting')).toBe(false);
      return first.id;
    });

    const record = await asOwnerA((tx) => getInvoice(tx, invoiceId));
    expect(record?.status).toBe('in_review');
    expect(record?.draft).toBeNull();
    expect(record?.extraction).toEqual(EMPTY);
    expect(record?.sourceDocumentId).toBe(documentId);
    expect(await asOwnerB((tx) => getInvoice(tx, invoiceId))).toBeNull();
  });

  it('the database guard refuses a skipped state (uploaded -> in_review)', async () => {
    const { documentId, context } = await uploadAndClaim();
    const state = await sqlState(
      worker.withJob(context, async (tx) => {
        const inv = await createIntakeInvoice(tx, { documentId, extraction: EMPTY });
        await setInvoiceStatus(tx, inv.id, 'uploaded', 'in_review');
      }),
    );
    expect(state).toBe('55000');
  });

  it('cannot create an invoice for another document of the same tenant', async () => {
    const { context } = await uploadAndClaim();
    const other = await asOwnerA((tx) => registerDocument(tx, doc(w.tenantA)));
    const state = await sqlState(
      worker.withJob(context, (tx) =>
        createIntakeInvoice(tx, { documentId: other.id, extraction: EMPTY }),
      ),
    );
    expect(state).toBe('42501');
  });

  it('cannot write the draft, totals or number, and sees no other invoice', async () => {
    const { documentId, context } = await uploadAndClaim();
    const invoiceId = await worker.withJob(
      context,
      async (tx) => (await createIntakeInvoice(tx, { documentId, extraction: EMPTY })).id,
    );
    for (const sql of [
      `UPDATE invoices SET draft = '{}'::jsonb WHERE id = '${invoiceId}'`,
      `UPDATE invoices SET payable = 1 WHERE id = '${invoiceId}'`,
      `UPDATE invoices SET invoice_number = 'X' WHERE id = '${invoiceId}'`,
      `DELETE FROM invoices WHERE id = '${invoiceId}'`,
    ]) {
      expect(await sqlState(worker.withJob(context, (tx) => tx.query(sql))), sql).toBe('42501');
    }
    await worker.withJob(context, async (tx) => {
      const r = await tx.query<{ id: string }>('SELECT id FROM invoices');
      expect(r.rows.map((row) => row.id)).toEqual([invoiceId]); // not the seeded invoices of A or B
    });
  });

  it('after the lease expired the worker sees and changes nothing', async () => {
    const { documentId, context } = await uploadAndClaim();
    const invoiceId = await worker.withJob(
      context,
      async (tx) => (await createIntakeInvoice(tx, { documentId, extraction: EMPTY })).id,
    );
    await asRole(
      env.migratorUrl,
      "UPDATE jobs SET locked_until = now() - interval '1 second' WHERE id = $1",
      [context.jobId],
    );
    await worker.withJob(context, async (tx) => {
      expect((await tx.query('SELECT id FROM invoices')).rowCount).toBe(0);
      expect(await setInvoiceStatus(tx, invoiceId, 'uploaded', 'extracting')).toBe(false);
    });
  });
});

describe('draft is NULL until reviewed (CHECK invoices_draft_from_review)', () => {
  it('an invoice without a draft cannot be approved', async () => {
    const { documentId, context } = await uploadAndClaim();
    const invoiceId = await worker.withJob(context, async (tx) => {
      const inv = await createIntakeInvoice(tx, { documentId, extraction: EMPTY });
      const path = pathToReview();
      for (let i = 1; i < path.length; i++) {
        await setInvoiceStatus(tx, inv.id, path[i - 1] ?? 'uploaded', path[i] ?? 'uploaded');
      }
      return inv.id;
    });
    const refused = await sqlState(
      asOwnerA((tx) =>
        tx.query(`UPDATE invoices SET status = 'reviewed' WHERE id = $1`, [invoiceId]),
      ),
    );
    expect(refused).toBe('23514');
    // With a draft, the same approval is allowed.
    await asOwnerA((tx) =>
      tx.query(`UPDATE invoices SET draft = $2, status = 'reviewed' WHERE id = $1`, [
        invoiceId,
        sampleDraft(),
      ]),
    );
    const record = await asOwnerA((tx) => getInvoice(tx, invoiceId));
    expect(record?.status).toBe('reviewed');
    expect(record?.draft?.lines).toHaveLength(1);
  });

  it('typed-in invoices still have a draft and no extraction or source document', async () => {
    const record = await asOwnerA((tx) => getInvoice(tx, w.invoiceA));
    expect(record?.draft).not.toBeNull();
    expect(record?.extraction).toBeNull();
    expect(record?.sourceDocumentId).toBeNull();
  });
});

describe('getIntakeStatus (app side, polling)', () => {
  it('reports the document, its convert job and, once created, the invoice', async () => {
    const { documentId, context } = await uploadAndClaim();
    const before = await asOwnerA((tx) => getIntakeStatus(tx, documentId));
    expect(before?.job?.status).toBe('running');
    expect(before?.invoice).toBeNull();
    await worker.withJob(context, (tx) =>
      createIntakeInvoice(tx, { documentId, extraction: EMPTY }),
    );
    const after = await asOwnerA((tx) => getIntakeStatus(tx, documentId));
    expect(after?.invoice?.status).toBe('uploaded');
    expect(await asOwnerB((tx) => getIntakeStatus(tx, documentId))).toBeNull();
  });

  it('an unknown document is null', async () => {
    expect(await asOwnerA((tx) => getIntakeStatus(tx, randomUUID()))).toBeNull();
  });
});

describe('seedDemo', () => {
  it('is idempotent and gives the demo user owner rights on the demo tenant', async () => {
    await seedDemo(env.migratorUrl);
    expect((await seedDemo(env.migratorUrl)).created).toBe(false);
    const demo = createDb(env.appUrl);
    try {
      await demo.withTenant({ tenantId: DEMO_TENANT_ID, userId: DEMO_USER_ID }, async (tx) => {
        const d = await registerDocument(tx, doc(DEMO_TENANT_ID));
        expect(d.created).toBe(true);
      });
    } finally {
      await demo.close();
    }
  });
});
