import { createHash, randomUUID } from 'node:crypto';

import { type IncomingInvoice } from '@durchschlag/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { listIncomingAudit, readAuditChain, verifyAuditChain } from './audit.js';
import { createDb, type Tx } from './db.js';
import { ExportRefusedError, listExports, requestExport } from './exports.js';
import {
  enqueueIncomingValidate,
  findRecordedInvoice,
  getIncoming,
  getIncomingFile,
  insertIncoming,
  insertIncomingValidation,
  latestIncomingValidation,
  listExportIncoming,
  listIncoming,
  listIncomingRepeats,
  lockIncomingReceipt,
  type NewIncoming,
  recheckIncoming,
  recordIncomingDownload,
  recordIncomingViewed,
  registerIncoming,
  sellerHistory,
  setIncomingStatus,
  settleIncomingFile,
} from './incoming.js';
import { createWorkerDb, type JobContext, registerDocument } from './queue.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

const env = inject('db');
const db = createDb(env.appUrl);
const worker = createWorkerDb(env.workerUrl);
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  // Received invoices cannot be deleted, and the other test files of this throwaway database delete all documents.
  // Only the owner of the tables can lift the guard, which no runtime role is.
  await asRole(
    env.migratorUrl,
    `ALTER TABLE incoming_invoices DISABLE TRIGGER USER;
     ALTER TABLE incoming_validations DISABLE TRIGGER USER;
     DELETE FROM export_incoming; DELETE FROM incoming_files; DELETE FROM incoming_validations;
     DELETE FROM incoming_invoices;
     ALTER TABLE incoming_invoices ENABLE TRIGGER USER;
     ALTER TABLE incoming_validations ENABLE TRIGGER USER;`,
  );
  await db.close();
  await worker.close();
});

const as = <T>(tenantId: string, userId: string, fn: (tx: Tx) => Promise<T>) =>
  db.withTenant({ tenantId, userId }, fn);
const owner = <T>(fn: (tx: Tx) => Promise<T>) => as(w.tenantA, w.ownerA, fn);
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

const empty = {
  name: null,
  vatId: null,
  taxNumber: null,
  street: null,
  postalCode: null,
  city: null,
  country: null,
  email: null,
  phone: null,
  contact: null,
};

const content = (number: string, issueDate = '2026-11-03'): IncomingInvoice => ({
  syntax: 'cii',
  profile: 'urn:cen.eu:en16931:2017',
  number,
  typeCode: '380',
  creditNote: false,
  issueDate,
  dueDate: '2026-11-17',
  deliveryDate: null,
  currency: 'EUR',
  buyerReference: null,
  orderReference: null,
  seller: { ...empty, name: 'Mehlwerk Nord GmbH', vatId: 'DE987654328' },
  buyer: { ...empty, name: 'Bäckerei Muster GmbH' },
  payeeName: null,
  lines: [],
  adjustments: [],
  vatGroups: [],
  totals: {
    lineTotal: null,
    allowanceTotal: null,
    chargeTotal: null,
    taxExclusive: null,
    taxTotal: null,
    taxInclusive: null,
    prepaid: null,
    rounding: null,
    payable: '119.00',
  },
  accounts: [{ iban: 'DE89370400440532013000', bic: null, holder: null }],
  paymentMeansCode: '58',
  paymentReference: null,
  paymentTerms: null,
  skonto: [],
  notes: [],
  problems: [],
  sources: {},
});

const newIncoming = (
  tenantId: string,
  documentId: string,
  number: string,
  change: Partial<NewIncoming> = {},
): NewIncoming => ({
  documentId,
  xmlSha256: sha(`${documentId}:xml`),
  xmlSizeBytes: 100,
  xmlStorageKey: `${tenantId}/incoming/${sha(`${documentId}:xml`)}.xml`,
  content: content(number),
  warnings: [],
  sellerNameKey: 'mehlwerknordgmbh',
  sellerVatId: 'DE987654328',
  skontoDate: null,
  payableCents: 11_900,
  ibans: 'DE89370400440532013000',
  bankWarning: false,
  ...change,
});

/** A stored file of the tenant, registered as received by its owner. */
async function upload(label: string, tenantId = w.tenantA, userId = w.ownerA) {
  return as(tenantId, userId, async (tx) => {
    const digest = sha(label);
    const { id } = await registerDocument(tx, {
      sha256: digest,
      mime: 'application/xml',
      sizeBytes: 100,
      displayName: `${label}.xml`,
      storageKey: `${tenantId}/${digest}`,
    });
    return { id, fresh: await registerIncoming(tx, id) };
  });
}

/** Claims jobs until the one of this type for this id, completing nothing else. */
async function claim(type: string, key: string, id: string): Promise<JobContext> {
  for (let round = 0; round < 20; round += 1) {
    const jobs = await worker.claimJobs('w-incoming', 20, 60);
    if (jobs.length === 0) break;
    for (const job of jobs) {
      const r = await asRole<{ v: string | null }>(
        env.migratorUrl,
        `SELECT payload ->> $2 AS v FROM jobs WHERE id = $1`,
        [job.jobId, key],
      );
      if (job.type === type && r.rows[0]?.v === id) {
        return {
          jobId: job.jobId,
          workerId: 'w-incoming',
          attempt: job.attempt,
          tenantId: job.tenantId,
        };
      }
    }
  }
  throw new Error(`no ${type} job`);
}

/** Uploads a file and records it as an invoice the way the receive job does. */
async function receive(
  label: string,
  number: string,
  change: Partial<NewIncoming> = {},
  tenantId = w.tenantA,
  userId = w.ownerA,
) {
  const { id: documentId } = await upload(label, tenantId, userId);
  const context = await claim('receive', 'documentId', documentId);
  const incomingId = await worker.withJob(context, async (tx) => {
    await lockIncomingReceipt(tx);
    const id = await insertIncoming(tx, newIncoming(tenantId, documentId, number, change));
    await settleIncomingFile(tx, documentId, { outcome: 'recorded', incomingId: id });
    await enqueueIncomingValidate(tx, id);
    return id;
  });
  await worker.completeJob(context);
  return { documentId, incomingId };
}

describe('receiving a file', () => {
  it('registers once: the same bytes again are not a second file', async () => {
    const first = await upload('same-bytes');
    const again = await upload('same-bytes');
    expect(first.fresh).toBe(true);
    expect(again).toEqual({ id: first.id, fresh: false });
    const jobs = await asRole(
      env.migratorUrl,
      `SELECT 1 FROM jobs WHERE type = 'receive' AND payload ->> 'documentId' = $1`,
      [first.id],
    );
    expect(jobs.rowCount).toBe(1);
  });

  it('gives a file whose processing died another attempt', async () => {
    const { id } = await upload('dies');
    const context = await claim('receive', 'documentId', id);
    await worker.withJob(context, (tx) =>
      settleIncomingFile(tx, id, { outcome: 'refused', code: 'processing_failed' }),
    );
    await worker.completeJob(context);
    expect((await upload('dies')).fresh).toBe(false);
    expect(await owner((tx) => getIncomingFile(tx, id))).toMatchObject({ outcome: 'pending' });
    await claim('receive', 'documentId', id);
  });

  it('an advisor may not register, and nobody else sees the file', async () => {
    const { id } = await upload('mine');
    expect(await sqlState(as(w.tenantA, w.advisorA, (tx) => registerIncoming(tx, id)))).toBe(
      '42501',
    );
    expect(await as(w.tenantB, w.ownerB, (tx) => getIncomingFile(tx, id))).toBeNull();
    // Tenant B cannot register A's document under its own name either.
    expect(await sqlState(as(w.tenantB, w.ownerB, (tx) => registerIncoming(tx, id)))).toBe('22023');
  });

  it('the app role cannot write an invoice, a verdict or an outcome itself', async () => {
    const { id } = await upload('forged');
    for (const statement of [
      `UPDATE incoming_files SET outcome = 'recorded' WHERE document_id = '${id}'`,
      `INSERT INTO incoming_validations (tenant_id, incoming_id, verdict)
       VALUES ('${w.tenantA}', '${randomUUID()}', 'valid')`,
      `UPDATE incoming_invoices SET content = '{}'`,
      `UPDATE incoming_invoices SET verdict = 'valid'`,
      `DELETE FROM incoming_invoices`,
    ]) {
      expect(await sqlState(owner((tx) => tx.query(statement))), statement).toBe('42501');
    }
  });
});

describe('the recorded invoice', () => {
  it('is visible to its tenant only, immutable even for the owner of the database, and never deleted', async () => {
    const { incomingId } = await receive('immutable', 'RE-1');
    expect(await owner((tx) => getIncoming(tx, incomingId))).toMatchObject({
      status: 'received',
      verdict: 'pending',
      payableCents: 11_900,
    });
    expect(await as(w.tenantB, w.ownerB, (tx) => getIncoming(tx, incomingId))).toBeNull();
    for (const statement of [
      `UPDATE incoming_invoices SET payable_cents = 1 WHERE id = $1`,
      `UPDATE incoming_invoices SET ibans = 'DE02120300000000202051' WHERE id = $1`,
      `UPDATE incoming_invoices SET status = 'paid' WHERE id = $1`,
      `DELETE FROM incoming_invoices WHERE id = $1`,
    ]) {
      expect(await sqlState(asRole(env.migratorUrl, statement, [incomingId])), statement).toBe(
        '55000',
      );
    }
  });

  it('refuses a second record with the same seller VAT ID and number', async () => {
    await receive('number-one', 'RE-DOUBLE');
    const { id } = await upload('number-two');
    const context = await claim('receive', 'documentId', id);
    expect(
      await sqlState(
        worker.withJob(context, (tx) =>
          insertIncoming(tx, newIncoming(w.tenantA, id, 'RE-DOUBLE')),
        ),
      ),
    ).toBe('23505');
    const match = await worker.withJob(context, (tx) =>
      findRecordedInvoice(tx, {
        xmlSha256: sha('other'),
        sellerVatId: 'DE987654328',
        invoiceNumber: 'RE-DOUBLE',
      }),
    );
    expect(match).toMatchObject({ payableCents: 11_900, issueDate: '2026-11-03' });
    if (!match) return;
    await worker.withJob(context, (tx) =>
      settleIncomingFile(tx, id, {
        outcome: 'duplicate',
        incomingId: match.id,
        differences: ['iban'],
        otherIban: 'DE02120300000000202051',
      }),
    );
    expect(await owner((tx) => listIncomingRepeats(tx, match.id))).toMatchObject([
      { differences: ['iban'], otherIban: 'DE02120300000000202051' },
    ]);
    const page = await owner((tx) => listIncoming(tx, { q: 'RE-DOUBLE' }));
    expect(page.rows).toMatchObject([{ id: match.id, bankWarning: true }]);
  });

  it('cannot be recorded for another document than the one of the job', async () => {
    const { id: mine } = await upload('job-document');
    const { id: other } = await upload('other-document');
    const context = await claim('receive', 'documentId', mine);
    expect(
      await sqlState(
        worker.withJob(context, (tx) => insertIncoming(tx, newIncoming(w.tenantA, other, 'X-1'))),
      ),
    ).toBe('42501');
  });

  it('keeps the bank history by VAT ID and, without a match, by name', async () => {
    const at = (vatId: string | null, nameKey: string) => ({
      sellerVatId: vatId,
      sellerNameKey: nameKey,
    });
    await receive('hist-1', 'H-1', { ...at('DE111111117', 'kornbude'), ibans: 'IBAN-A' });
    await receive('hist-2', 'H-2', {
      ...at('DE111111117', 'kornbude'),
      ibans: 'IBAN-B',
      bankWarning: true,
    });
    const { id } = await upload('hist-3');
    const context = await claim('receive', 'documentId', id);
    const history = await worker.withJob(context, async (tx) => ({
      byVat: await sellerHistory(tx, {
        vatId: 'DE111111117',
        nameKey: 'renamed',
        invoiceNumber: 'H-2',
      }),
      withoutVat: await sellerHistory(tx, {
        vatId: null,
        nameKey: 'kornbude',
        invoiceNumber: 'H-9',
      }),
      newVatSameName: await sellerHistory(tx, {
        vatId: 'DE222222225',
        nameKey: 'kornbude',
        invoiceNumber: 'H-9',
      }),
      stranger: await sellerHistory(tx, { vatId: null, nameKey: '', invoiceNumber: '' }),
    }));
    expect(history.byVat).toEqual({
      count: 2,
      lastIbans: 'IBAN-B',
      trustedIbans: 'IBAN-A',
      sameNumber: true,
    });
    expect(history.withoutVat).toMatchObject({ count: 2, trustedIbans: 'IBAN-A' });
    expect(history.newVatSameName).toMatchObject({ count: 2, trustedIbans: 'IBAN-A' });
    expect(history.stranger).toEqual({
      count: 0,
      lastIbans: null,
      trustedIbans: null,
      sameNumber: false,
    });
  });

  it('walks the list newest first by keyset and filters by verdict, date and text', async () => {
    const t = { tenantId: w.tenantB, userId: w.ownerB };
    for (const [n, day] of [
      ['L-1', '2026-03-01'],
      ['L-2', '2026-03-02'],
      ['L-3', '2026-03-02'],
      ['L-4', '2026-03-04'],
    ] as const) {
      await receive(
        `list-${n}`,
        n,
        { content: content(n, day), sellerVatId: null },
        t.tenantId,
        t.userId,
      );
    }
    const seen: string[] = [];
    let after: string | undefined;
    do {
      const page = await db.withTenant(t, (tx) =>
        listIncoming(tx, { limit: 2, ...(after ? { after } : {}) }),
      );
      seen.push(...page.rows.map((r) => r.invoiceNumber));
      after = page.next ?? undefined;
    } while (after);
    expect(seen).toHaveLength(4);
    expect(seen[0]).toBe('L-4');
    expect(seen[3]).toBe('L-1');
    const numbers = async (query: Parameters<typeof listIncoming>[1]) =>
      (await db.withTenant(t, (tx) => listIncoming(tx, query))).rows.map((r) => r.invoiceNumber);
    expect(await numbers({ from: '2026-03-04' })).toEqual(['L-4']);
    expect(await numbers({ q: 'L-1' })).toEqual(['L-1']);
    expect(await numbers({ q: '%' })).toEqual([]);
    expect(await numbers({ verdict: 'valid' })).toEqual([]);
    expect(await numbers({ verdict: 'other' })).toHaveLength(4);
  });
});

describe('validation, status and audit', () => {
  it('stores the answers, moves the status and writes an intact chain', async () => {
    const { incomingId } = await receive('audit', 'A-1');
    const context = await claim('incoming_validate', 'incomingId', incomingId);
    await worker.withJob(context, (tx) =>
      insertIncomingValidation(tx, {
        incomingId,
        verdict: 'invalid',
        scenario: 'EN16931 (CII)',
        findings: [{ ruleId: 'BR-CO-15', level: 'error', technical: 'x' }],
        report: null,
      }),
    );
    await worker.completeJob(context);
    expect(await owner((tx) => latestIncomingValidation(tx, incomingId))).toMatchObject({
      verdict: 'invalid',
      scenario: 'EN16931 (CII)',
    });

    // "Check again" queues one job, however often it is pressed.
    for (let i = 0; i < 2; i += 1)
      expect(await owner((tx) => recheckIncoming(tx, incomingId))).toBe(true);
    const queued = await asRole(
      env.migratorUrl,
      `SELECT 1 FROM jobs WHERE type = 'incoming_validate' AND payload ->> 'incomingId' = $1
        AND status = 'queued'`,
      [incomingId],
    );
    expect(queued.rowCount).toBe(1);

    expect(await owner((tx) => setIncomingStatus(tx, incomingId, 'pay'))).toBe(false);
    expect(
      await owner((tx) => setIncomingStatus(tx, incomingId, 'check', { bankConfirmed: true })),
    ).toBe(true);
    expect(await owner((tx) => setIncomingStatus(tx, incomingId, 'check'))).toBe(false);
    expect(await owner((tx) => setIncomingStatus(tx, incomingId, 'pay'))).toBe(true);
    expect((await owner((tx) => getIncoming(tx, incomingId)))?.paidAt).toBeInstanceOf(Date);
    expect(await owner((tx) => setIncomingStatus(tx, incomingId, 'revert_payment'))).toBe(true);
    const after = await owner((tx) => getIncoming(tx, incomingId));
    expect(after).toMatchObject({ status: 'checked', paidAt: null, verdict: 'invalid' });
    expect(after?.checkedAt).toBeInstanceOf(Date);
    expect(after?.bankConfirmedAt).toBeInstanceOf(Date);

    // Once per person, not once per page load.
    for (let i = 0; i < 2; i += 1) await owner((tx) => recordIncomingViewed(tx, incomingId));
    await as(w.tenantA, w.advisorA, (tx) => recordIncomingViewed(tx, incomingId));
    expect(
      await as(w.tenantA, w.advisorA, (tx) => recordIncomingDownload(tx, incomingId, 'xml')),
    ).toBe(true);
    expect(await as(w.tenantB, w.ownerB, (tx) => recordIncomingViewed(tx, incomingId))).toBe(false);
    expect(
      await as(w.tenantB, w.ownerB, (tx) => recordIncomingDownload(tx, incomingId, 'xml')),
    ).toBe(false);

    const actions = (await owner((tx) => listIncomingAudit(tx, incomingId)))
      .map((e) => e.action)
      .reverse();
    expect(actions).toEqual([
      'incoming.received',
      'incoming.validated',
      'incoming.checked',
      'incoming.bank_confirmed',
      'incoming.paid',
      'incoming.payment_reverted',
      'incoming.viewed',
      'incoming.viewed',
      'incoming.downloaded',
    ]);
    const chain = await owner(async (tx) => verifyAuditChain(await readAuditChain(tx)));
    expect(chain.ok).toBe(true);
  });

  it('an advisor reads but neither moves the status nor asks for a new check', async () => {
    const { incomingId } = await receive('advisor', 'AD-1');
    const advisor = <T>(fn: (tx: Tx) => Promise<T>) => as(w.tenantA, w.advisorA, fn);
    expect(await advisor((tx) => getIncoming(tx, incomingId))).not.toBeNull();
    expect(await advisor((tx) => setIncomingStatus(tx, incomingId, 'check'))).toBe(false);
    expect(await sqlState(advisor((tx) => recheckIncoming(tx, incomingId)))).toBe('42501');
    expect(await as(w.tenantB, w.ownerB, (tx) => recheckIncoming(tx, incomingId))).toBe(false);
  });
});

describe('export and storage', () => {
  it('takes incoming invoices into a date range export, for an advisor too, and keeps their files', async () => {
    const { incomingId } = await receive('export', 'EX-1', {
      content: content('EX-1', '2041-06-01'),
      sellerVatId: null,
    });
    const range = { from: '2041-01-01', to: '2041-12-31' };
    const exportId = await as(w.tenantA, w.advisorA, (tx) =>
      requestExport(tx, { kind: 'gobd', ...range }),
    );
    expect((await owner((tx) => listExports(tx, 1)))[0]).toMatchObject({
      id: exportId,
      invoiceCount: 0,
      incomingCount: 1,
    });
    const context = await claim('export', 'exportId', exportId);
    const rows = await worker.withJob(context, (tx) => listExportIncoming(tx, exportId));
    expect(rows.map((r) => r.id)).toEqual([incomingId]);
    await expect(
      owner((tx) => requestExport(tx, { kind: 'csv', ...range })),
    ).rejects.toBeInstanceOf(ExportRefusedError);
    const referenced = await worker.storageKeyReferenced(rows[0]?.xmlStorageKey ?? '');
    expect(referenced).toBe(true);
  });
});
