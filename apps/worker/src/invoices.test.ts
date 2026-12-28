import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  computeTotals,
  buildInvoice,
  type Invoice,
  InvoiceDraftSchema,
  TenantMasterDataSchema,
} from '@durchschlag/core';
import {
  auditHead,
  confirmReview,
  createDb,
  createWorkerDb,
  enqueueJob,
  finalizeInvoice,
  getInvoice,
  listArtifacts,
  readAuditChain,
  retryArtifacts,
  type Tx,
  verifyTenantAudit,
} from '@durchschlag/db';
import {
  type BuildError,
  type EInvoiceFormat,
  type EInvoiceResult,
  generateXml,
  localServices,
} from '@durchschlag/einvoice';
import { artifactKey, createLocalStorage, keyPath } from '@durchschlag/storage';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Builder } from './invoice-build.js';
import type { Logger } from './log.js';
import { createRenderHandler } from './render.js';
import { createRunner, type Runner } from './runner.js';
import {
  clearQueue,
  env,
  jobRow,
  seedSandbox,
  seedTenant,
  sql,
  waitFor,
  type Seeded,
} from './test-support.js';
import { createValidateHandler } from './validate.js';

// Jobs `validate` and `render_artifacts` (ADR-0017) against a real PostgreSQL, with a fake builder in place of KoSIT,
// Gotenberg and Mustang (the real ones: invoices.services.test.ts). What is under test: states, snapshot, storage,
// retries, idempotency, and that no file ever carries the draft placeholder.
const app = createDb(env.appUrl, { max: 6 });
const workerDb = createWorkerDb(env.workerUrl, { max: 6 });
const root = mkdtempSync(join(tmpdir(), 'durchschlag-invoices-'));
const storage = createLocalStorage(root);
let tenant: Seeded;

const MASTER = TenantMasterDataSchema.parse({
  seller: {
    name: 'Muster Bäckerei GmbH',
    address: { street: 'Beispielallee 7', postalCode: '93047', city: 'Regensburg', country: 'DE' },
    vatId: 'DE123456788',
  },
  payment: { meansCode: '58', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' },
});

const DRAFT = InvoiceDraftSchema.parse({
  documentType: '380',
  issueDate: '2026-12-01',
  delivery: { date: '2026-11-30' },
  buyerReference: 'K-1042',
  buyer: {
    name: 'Café Beispiel GmbH',
    vatId: 'DE987654328',
    address: { street: 'Beispielweg 2', postalCode: '93049', city: 'Regensburg', country: 'DE' },
  },
  lines: [
    {
      id: '1',
      name: 'Roggenbrot 1 kg',
      quantity: '20',
      unitCode: 'H87',
      unitPrice: '4.50',
      vat: { category: 'S', rate: '7' },
    },
  ],
});

beforeAll(async () => {
  tenant = await seedTenant('Rechnungs Test GmbH');
  await sql(env.migratorUrl, 'INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2)', [
    tenant.tenantId,
    JSON.stringify(MASTER),
  ]);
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

const ctx = () => ({ tenantId: tenant.tenantId, userId: tenant.userId });
const asTenant = <T>(fn: (tx: Tx) => Promise<T>) => app.withTenant(ctx(), fn);

// --- the fake builder -------------------------------------------------------------------------------------------

interface Script {
  /** What the builder answers for a format: ok (default), rejected with these rule ids, or unavailable. */
  readonly xrechnung?: 'ok' | 'unavailable' | readonly string[];
  readonly zugferd?: 'ok' | 'unavailable' | readonly string[];
}

/** XML from the real generator (so the number and the seller are really in it); a stand-in PDF with the same facts. */
function fakeBuilder(script: Script = {}): { build: Builder; seen: Invoice[]; demo: unknown[] } {
  const seen: Invoice[] = [];
  const demo: unknown[] = [];
  const build: Builder = async (invoice, format: EInvoiceFormat, options) => {
    seen.push(invoice);
    demo.push(options.demo);
    const answer = script[format] ?? 'ok';
    if (answer === 'unavailable') {
      return {
        ok: false,
        error: { stage: 'kosit', reason: 'unavailable', ruleIds: [] } as BuildError,
      };
    }
    if (answer !== 'ok') {
      return {
        ok: false,
        error: {
          stage: 'kosit',
          reason: 'rejected',
          ruleIds: [...answer],
          report: {
            accepted: false,
            scenario: 'x',
            raw: '',
            findings: answer.map((id) => ({ id, level: 'error' as const, text: `[${id}] fake` })),
          },
        } as BuildError,
      };
    }
    const xml = await generateXml(invoice, format, {}, computeTotals(invoice));
    if (!xml.ok) throw new Error('xml');
    const xmlBytes = new TextEncoder().encode(xml.value);
    const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
    const pdfBytes = new TextEncoder().encode(
      `%PDF-1.7 fake ${invoice.number ?? '-'} ${invoice.seller.name}\n${xml.value}`,
    );
    return {
      ok: true,
      value: {
        format,
        xml: { bytes: xmlBytes, sha256: sha(xmlBytes) },
        ...(format === 'zugferd' ? { pdf: { bytes: pdfBytes, sha256: sha(pdfBytes) } } : {}),
        reports: {},
      } as unknown as EInvoiceResult,
    };
  };
  return { build, seen, demo };
}

const silent: Logger = () => undefined;
function start(handlers: Parameters<typeof createRunner>[0]['handlers']) {
  const runner = createRunner({
    db: workerDb,
    handlers,
    log: silent,
    workerId: 'w-invoices',
    concurrency: 1,
    pollMs: 20,
    leaseSeconds: 30,
    shutdownMs: 2000,
    retryBaseSeconds: 0.01,
  });
  runners.push(runner);
  runner.start();
  return runner;
}
const settled = (id: string) =>
  waitFor(
    async () => {
      const row = await jobRow(id);
      return ['done', 'dead'].includes(row.status) ? row : undefined;
    },
    20_000,
    'job settled',
  );

// --- fixtures -------------------------------------------------------------------------------------------------

/** A reviewed invoice: draft stored and review confirmed through the same function the web app uses. */
async function reviewed(draft = DRAFT, withXrechnung = true): Promise<string> {
  const id = randomUUID();
  await sql(
    env.migratorUrl,
    `INSERT INTO invoices (tenant_id, id, status, document_type, draft) VALUES ($1, $2, 'in_review', '380', $3)`,
    [tenant.tenantId, id, JSON.stringify(draft)],
  );
  const totals = computeTotals(buildInvoice(draft, MASTER));
  expect(await asTenant((tx) => confirmReview(tx, id, draft, totals, withXrechnung))).toBe(true);
  return id;
}
const enqueue = (type: 'validate' | 'render_artifacts', id: string, key = id) =>
  asTenant((tx) =>
    enqueueJob(tx, {
      type,
      dedupeKey: key,
      payload: { invoiceId: id },
      maxAttempts: type === 'validate' ? 3 : 5,
    }),
  );
const statusOf = async (id: string) => (await asTenant((tx) => getInvoice(tx, id)))?.status;

describe('validate', () => {
  it('a passing draft becomes validated, with the verdict and the master data it used', async () => {
    const id = await reviewed();
    const { build, seen } = fakeBuilder();
    start({ validate: createValidateHandler({ build, services: localServices() }) });
    const job = await enqueue('validate', id);
    expect(await settled(job.id)).toMatchObject({ status: 'done' });

    expect(await statusOf(id)).toBe('validated');
    const v = await sql<{ outcome: string; round: number; same: boolean }>(
      env.migratorUrl,
      `SELECT v.outcome, v.round, v.master_updated_at = m.updated_at AS same
         FROM invoice_validations v JOIN tenant_master_data m ON m.tenant_id = v.tenant_id WHERE v.invoice_id = $1`,
      [id],
    );
    expect(v.rows).toEqual([{ outcome: 'passed', round: 1, same: true }]);
    // Both formats, with the placeholder number: it is a draft.
    expect(seen.map((i) => i.number)).toEqual(['ENTWURF', 'ENTWURF']);
  });

  it('a rejected draft becomes validation_failed with the rule ids; the reviewer can edit again', async () => {
    const id = await reviewed();
    const { build } = fakeBuilder({ xrechnung: ['BR-DE-15'], zugferd: ['BR-CO-10', 'BR-DE-15'] });
    start({ validate: createValidateHandler({ build, services: localServices() }) });
    await settled((await enqueue('validate', id)).id);

    expect(await statusOf(id)).toBe('validation_failed');
    const v = await sql<{ outcome: string; findings: { ruleId: string; stage: string }[] }>(
      env.migratorUrl,
      'SELECT outcome, findings FROM invoice_validations WHERE invoice_id = $1',
      [id],
    );
    expect(v.rows[0]?.outcome).toBe('rejected');
    expect(v.rows[0]?.findings.map((f) => f.ruleId)).toEqual(['BR-CO-10', 'BR-DE-15']);
  });

  it('a date in the future or a missing service date is rejected without calling any service', async () => {
    const id = await reviewed(
      InvoiceDraftSchema.parse({ ...DRAFT, issueDate: '2999-01-01', delivery: undefined }),
    );
    const { build, seen } = fakeBuilder();
    start({ validate: createValidateHandler({ build, services: localServices() }) });
    await settled((await enqueue('validate', id)).id);
    expect(await statusOf(id)).toBe('validation_failed');
    expect(seen).toEqual([]);
    const v = await sql<{ findings: { ruleId: string }[] }>(
      env.migratorUrl,
      'SELECT findings FROM invoice_validations WHERE invoice_id = $1',
      [id],
    );
    expect(v.rows[0]?.findings.map((f) => f.ruleId)).toEqual(['DS-DATE-FUTURE', 'DS-SERVICE-DATE']);
  });

  it('unreachable services are no verdict: three attempts, then the invoice says failed (origin reviewed)', async () => {
    const id = await reviewed();
    const { build } = fakeBuilder({ xrechnung: 'unavailable' });
    start({ validate: createValidateHandler({ build, services: localServices() }) });
    const job = await enqueue('validate', id);
    expect(await settled(job.id)).toMatchObject({ status: 'done', attempts: 3 });
    const row = await sql<{ status: string; failed_origin: string }>(
      env.migratorUrl,
      'SELECT status, failed_origin FROM invoices WHERE id = $1',
      [id],
    );
    expect(row.rows[0]).toEqual({ status: 'failed', failed_origin: 'reviewed' });
    const none = await sql(
      env.migratorUrl,
      'SELECT 1 FROM invoice_validations WHERE invoice_id = $1',
      [id],
    );
    expect(none.rowCount).toBe(0);
  });

  it('a second run of the same job changes nothing (at least once delivery)', async () => {
    const id = await reviewed();
    const { build, seen } = fakeBuilder();
    start({ validate: createValidateHandler({ build, services: localServices() }) });
    await settled((await enqueue('validate', id, 'a')).id);
    const calls = seen.length;
    await settled((await enqueue('validate', id, 'b')).id);
    expect(seen.length).toBe(calls);
    expect(await statusOf(id)).toBe('validated');
  });
});

/** A validated invoice, finalized by the web app's function. Returns its id and number. */
async function finalized(withXrechnung = true): Promise<{ id: string; number: string }> {
  const id = await reviewed(DRAFT, withXrechnung);
  await sql(env.migratorUrl, `UPDATE invoices SET status = 'validated' WHERE id = $1`, [id]);
  await sql(
    env.migratorUrl,
    `INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, master_updated_at)
     SELECT $1, $2, 1, 'passed', updated_at FROM tenant_master_data WHERE tenant_id = $1`,
    [tenant.tenantId, id],
  );
  const number = await asTenant((tx) => finalizeInvoice(tx, id));
  if (!number) throw new Error('not finalized');
  return { id, number };
}

describe('render_artifacts', () => {
  it('stores both files under their hash, with the real number and never the draft placeholder', async () => {
    const { id, number } = await finalized();
    const { build, seen } = fakeBuilder();
    start({ render_artifacts: createRenderHandler({ build, services: localServices(), storage }) });
    expect(await settled((await enqueue('render_artifacts', id)).id)).toMatchObject({
      status: 'done',
    });

    const invoice = await asTenant((tx) => getInvoice(tx, id));
    expect(invoice?.artifactsStatus).toBe('ready');
    expect(seen.map((i) => i.number)).toEqual([number, number]);

    const artifacts = await asTenant((tx) => listArtifacts(tx, id));
    expect(artifacts.map((a) => [a.kind, a.format])).toEqual([
      ['pdf', 'zugferd'],
      ['xml', 'xrechnung'],
    ]);
    for (const a of artifacts) {
      expect(a.storageKey).toBe(artifactKey(tenant.tenantId, a.sha256, a.kind));
      const bytes = readFileSync(keyPath(root, a.storageKey));
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(a.sha256);
      expect(a.sizeBytes).toBe(bytes.length);
      const text = bytes.toString('utf8');
      expect(text).toContain(number);
      expect(text).not.toContain('ENTWURF');
    }
  });

  it('the audit chain records ready, in order, and still verifies', async () => {
    const { id } = await finalized();
    const { build } = fakeBuilder();
    start({ render_artifacts: createRenderHandler({ build, services: localServices(), storage }) });
    await settled((await enqueue('render_artifacts', id)).id);
    const actions = (await asTenant(readAuditChain))
      .filter((e) => e.targetId === id)
      .map((e) => `${e.actorKind}:${e.action}`);
    expect(actions).toEqual([
      'user:review.confirmed',
      'system:validation.passed',
      'user:invoice.finalized',
      'worker:artifacts.ready',
    ]);
    expect(await asTenant(verifyTenantAudit)).toMatchObject({ ok: true });
    expect(await asTenant(auditHead)).not.toBeNull();
  });

  it('renders from the snapshot: a master data change after finalization changes nothing, not even on a retry', async () => {
    const { id, number } = await finalized();
    // First the services are down for good: the job gives up and the invoice says failed. Its number stays.
    const down = fakeBuilder({ xrechnung: 'unavailable' });
    const runner = start({
      render_artifacts: createRenderHandler({
        build: down.build,
        services: localServices(),
        storage,
      }),
    });
    const first = await enqueue('render_artifacts', id, 'first');
    expect(await settled(first.id)).toMatchObject({ status: 'done', attempts: 5 });
    let invoice = await asTenant((tx) => getInvoice(tx, id));
    expect(invoice).toMatchObject({ artifactsStatus: 'failed', invoiceNumber: number });
    expect(await asTenant((tx) => listArtifacts(tx, id))).toEqual([]);
    await runner.stop();

    // The owner changes the IBAN and the company name meanwhile.
    const changed = {
      ...MASTER,
      seller: { ...MASTER.seller, name: 'Neue Firma AG' },
      payment: { ...MASTER.payment, iban: 'DE02120300000000202051' },
    };
    await sql(env.migratorUrl, 'UPDATE tenant_master_data SET master = $2 WHERE tenant_id = $1', [
      tenant.tenantId,
      JSON.stringify(changed),
    ]);

    // "Erneut erzeugen": failed -> pending, a new job. The services are back.
    expect(await asTenant((tx) => retryArtifacts(tx, id))).toBe(true);
    const up = fakeBuilder();
    start({
      render_artifacts: createRenderHandler({
        build: up.build,
        services: localServices(),
        storage,
      }),
    });
    await settled((await enqueue('render_artifacts', id, 'second')).id);

    invoice = await asTenant((tx) => getInvoice(tx, id));
    expect(invoice).toMatchObject({ artifactsStatus: 'ready', invoiceNumber: number });
    expect(up.seen.every((i) => i.seller.name === MASTER.seller.name)).toBe(true);
    expect(up.seen.every((i) => i.payment?.iban === MASTER.payment.iban)).toBe(true);
    for (const a of await asTenant((tx) => listArtifacts(tx, id))) {
      const text = readFileSync(keyPath(root, a.storageKey), 'utf8');
      expect(text).not.toContain('Neue Firma');
      expect(text).not.toContain('DE02120300000000202051');
    }
    // The same inputs give the same XML, byte for byte: a render is reproducible.
    const again = fakeBuilder();
    const rebuilt = await again.build(up.seen[0] as Invoice, 'xrechnung', {
      services: localServices(),
    });
    const stored = (await asTenant((tx) => listArtifacts(tx, id))).find((a) => a.kind === 'xml');
    expect(rebuilt.ok && rebuilt.value.xml.sha256).toBe(stored?.sha256);
  });

  it('a permanent rejection ends in failed at once, without retries; the number stays', async () => {
    const { id, number } = await finalized();
    const { build } = fakeBuilder({ zugferd: ['PDF-A3'] });
    start({ render_artifacts: createRenderHandler({ build, services: localServices(), storage }) });
    expect(await settled((await enqueue('render_artifacts', id)).id)).toMatchObject({
      status: 'done',
      attempts: 1,
    });
    expect(await asTenant((tx) => getInvoice(tx, id))).toMatchObject({
      artifactsStatus: 'failed',
      invoiceNumber: number,
    });
  });

  it('running the same job twice stores nothing twice', async () => {
    const { id } = await finalized();
    const { build, seen } = fakeBuilder();
    start({ render_artifacts: createRenderHandler({ build, services: localServices(), storage }) });
    await settled((await enqueue('render_artifacts', id, 'a')).id);
    const calls = seen.length;
    await settled((await enqueue('render_artifacts', id, 'b')).id);
    expect(seen.length).toBe(calls);
    expect(await asTenant((tx) => listArtifacts(tx, id))).toHaveLength(2);
  });

  it('the worker role sees no invoice without a held lease', async () => {
    await finalized();
    const probe = await sql<{ n: string }>(env.workerUrl, 'SELECT count(*) AS n FROM invoices');
    expect(probe.rows[0]?.n).toBe('0');
  });
});

describe('a demo sandbox (ADR-0006)', () => {
  it('is marked in the check and in the final files; a real company never is', async () => {
    const real = tenant;
    const run = async (): Promise<unknown[]> => {
      const { build, demo } = fakeBuilder();
      const runner = start({
        validate: createValidateHandler({ build, services: localServices() }),
        render_artifacts: createRenderHandler({ build, services: localServices(), storage }),
      });
      const id = await reviewed();
      expect(await settled((await enqueue('validate', id)).id)).toMatchObject({ status: 'done' });
      expect(await asTenant((tx) => finalizeInvoice(tx, id))).not.toBeNull();
      expect(await settled((await enqueue('render_artifacts', id)).id)).toMatchObject({
        status: 'done',
      });
      await runner.stop();
      return demo;
    };
    expect(await run()).toEqual([false, false, false, false]);
    try {
      tenant = await seedSandbox();
      await sql(
        env.migratorUrl,
        'INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2)',
        [tenant.tenantId, JSON.stringify(MASTER)],
      );
      expect(await run()).toEqual([true, true, true, true]);
    } finally {
      tenant = real;
    }
  });
});

describe('only the chosen formats', () => {
  it('ZUGFeRD only: validate builds one format, render stores one file and the invoice is ready', async () => {
    const id = await reviewed(DRAFT, false);
    const validation = fakeBuilder();
    start({
      validate: createValidateHandler({ build: validation.build, services: localServices() }),
      render_artifacts: createRenderHandler({
        build: validation.build,
        services: localServices(),
        storage,
      }),
    });
    await settled((await enqueue('validate', id)).id);
    expect(await statusOf(id)).toBe('validated');
    expect(validation.seen).toHaveLength(1); // zugferd only
    const number = await asTenant((tx) => finalizeInvoice(tx, id));
    expect(number).toMatch(/^RE-2026-\d{4}$/);
    validation.seen.length = 0;
    await settled((await enqueue('render_artifacts', id)).id);
    expect(validation.seen).toHaveLength(1);
    const artifacts = await asTenant((tx) => listArtifacts(tx, id));
    expect(artifacts.map((a) => [a.kind, a.format])).toEqual([['pdf', 'zugferd']]);
    expect((await asTenant((tx) => getInvoice(tx, id)))?.artifactsStatus).toBe('ready');
  });

  it('a draft that XRechnung would reject passes when XRechnung was not chosen', async () => {
    const id = await reviewed(DRAFT, false);
    const { build } = fakeBuilder({ xrechnung: ['PEPPOL-EN16931-R010'] });
    start({ validate: createValidateHandler({ build, services: localServices() }) });
    await settled((await enqueue('validate', id)).id);
    expect(await statusOf(id)).toBe('validated');
  });

  it('and is rejected when it was chosen', async () => {
    const id = await reviewed(DRAFT, true);
    const { build } = fakeBuilder({ xrechnung: ['PEPPOL-EN16931-R010'] });
    start({ validate: createValidateHandler({ build, services: localServices() }) });
    await settled((await enqueue('validate', id)).id);
    expect(await statusOf(id)).toBe('validation_failed');
  });
});
