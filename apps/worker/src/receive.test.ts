import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createDb,
  createWorkerDb,
  getIncoming,
  getIncomingFile,
  type IncomingFileState,
  latestIncomingValidation,
  listIncomingRepeats,
  registerDocument,
  registerIncoming,
  requestExport,
  setIncomingStatus,
} from '@durchschlag/db';
import type { HttpOptions } from '@durchschlag/einvoice';
import { EXPORT_ZIP_LIMITS, inspectZipFile } from '@durchschlag/ooxml';
import { incomingXml, OTHER_IBAN, SUPPLIER_IBAN } from '@durchschlag/einvoice/testing';
import { createLocalStorage, keyPath } from '@durchschlag/storage';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createExportHandler } from './export.js';
import { readPdfInvoiceXml } from './extract/pdf-attachments.js';
import { createIncomingValidateHandler } from './incoming-validate.js';
import type { Logger } from './log.js';
import { createReceiveHandler } from './receive.js';
import { createRunner, type Runner } from './runner.js';
import { clearQueue, env, type Seeded, seedTenant, sql, waitFor } from './test-support.js';
import { pdfFile } from './testing/pdf-writer.js';

// The jobs `receive` and `incoming_validate` against a real PostgreSQL, with the real runner and attachment child
// and a fake KoSIT (the real one: receive.services.test.ts).

const app = createDb(env.appUrl);
const workerDb = createWorkerDb(env.workerUrl, { max: 6 });
const root = mkdtempSync(join(tmpdir(), 'durchschlag-receive-'));
const storage = createLocalStorage(root);
const script = fileURLToPath(new URL('../dist/extract/pdf-attachments-child.js', import.meta.url));
let tenant: Seeded;

beforeAll(async () => {
  tenant = await seedTenant('Eingang Test GmbH');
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

const silent: Logger = () => undefined;
const down: NonNullable<HttpOptions['fetch']> = () => Promise.reject(new Error('ECONNREFUSED'));
/** A KoSIT that accepts everything under one scenario. */
const accepts: NonNullable<HttpOptions['fetch']> = () =>
  Promise.resolve(
    new Response(
      `<rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1"
        xmlns:s="http://www.xoev.de/de/validator/framework/1/scenarios">
        <rep:scenarioMatched><s:name>EN16931 (CII)</s:name></rep:scenarioMatched>
        <rep:assessment><rep:accept/></rep:assessment></rep:report>`,
    ),
  );

function start(fetch: NonNullable<HttpOptions['fetch']> = accepts, retryBaseSeconds = 60) {
  const runner = createRunner({
    db: workerDb,
    handlers: {
      export: createExportHandler({ storage }),
      receive: createReceiveHandler({
        storage,
        readAttachment: (pdf, options) => readPdfInvoiceXml(pdf, { ...options, script }),
      }),
      incoming_validate: createIncomingValidateHandler({
        storage,
        kosit: { baseUrl: 'http://kosit.test', fetch, attempts: 1 },
      }),
    },
    log: silent,
    workerId: 'w-receive',
    concurrency: 2,
    pollMs: 20,
    leaseSeconds: 30,
    shutdownMs: 2000,
    retryBaseSeconds,
  });
  runners.push(runner);
  runner.start();
}

const asOwner = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) =>
  app.withTenant({ tenantId: tenant.tenantId, userId: tenant.userId }, fn);

/** Stores bytes like the web app does. */
async function upload(bytes: Buffer, mime = 'application/xml') {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const storageKey = `${tenant.tenantId}/${sha256}`;
  await storage.write(storageKey, bytes);
  return asOwner(async (tx) => {
    const { id } = await registerDocument(tx, {
      sha256,
      mime,
      sizeBytes: bytes.length,
      displayName: 'Eingang',
      storageKey,
    });
    await registerIncoming(tx, id);
    return id;
  });
}

async function settled(documentId: string): Promise<IncomingFileState> {
  let state: IncomingFileState | null = null;
  await waitFor(
    async () => {
      state = await asOwner((tx) => getIncomingFile(tx, documentId));
      return state?.outcome !== 'pending';
    },
    10_000,
    'a settled file',
  ).catch(async (e: unknown) => {
    const jobs = await sql(env.migratorUrl, 'SELECT type, status, attempts, last_error FROM jobs');
    console.log(jobs.rows);
    throw e;
  });
  return state as unknown as IncomingFileState;
}

const validated = async (incomingId: string) => {
  await waitFor(
    async () => (await asOwner((tx) => latestIncomingValidation(tx, incomingId))) !== null,
    10_000,
    'a verdict',
  );
  return asOwner((tx) => latestIncomingValidation(tx, incomingId));
};

/** A fresh number per test, so tests do not see each other's invoices as duplicates. */
const xml = async (change: Parameters<typeof incomingXml>[1] = {}, format: 'CII' | 'UBL' = 'CII') =>
  Buffer.from(await incomingXml(format, { number: `N-${randomUUID().slice(0, 8)}`, ...change }));

describe('receive', () => {
  it('records the invoice, keeps the XML byte for byte and stores the verdict and report', async () => {
    start();
    const bytes = await xml();
    const file = await settled(await upload(bytes));
    expect(file.outcome).toBe('recorded');
    const id = file.incomingId ?? '';
    const invoice = await asOwner((tx) => getIncoming(tx, id));
    expect(invoice).toMatchObject({
      syntax: 'cii',
      xmlSha256: createHash('sha256').update(bytes).digest('hex'),
      payableCents: 63_751,
      skontoDate: '2026-12-14',
    });
    expect(readFileSync(keyPath(root, invoice?.xmlStorageKey ?? '')).equals(bytes)).toBe(true);
    const verdict = await validated(id);
    expect(verdict).toMatchObject({ verdict: 'valid', scenario: 'EN16931 (CII)' });
    expect(readFileSync(keyPath(root, verdict?.reportStorageKey ?? ''), 'utf8')).toContain(
      'accept',
    );
  });

  it('records a MINIMUM profile with its own warning', async () => {
    start();
    const bytes = Buffer.from(
      (await xml())
        .toString('utf8')
        .replace('>urn:cen.eu:en16931:2017<', '>urn:factur-x.eu:1p0:minimum<'),
    );
    const file = await settled(await upload(bytes));
    expect(file.outcome).toBe('recorded');
    const invoice = await asOwner((tx) => getIncoming(tx, file.incomingId ?? ''));
    expect(invoice?.warnings.map((w) => w.code)).toContain('profile_incomplete');
    await validated(file.incomingId ?? '');
  });

  it('takes the XML out of a PDF and keeps both', async () => {
    start();
    const inner = await xml();
    const pdf = pdfFile([{ texts: [] }], {
      attachments: [{ name: 'factur-x.xml', data: inner, compress: true }],
    });
    const file = await settled(await upload(pdf, 'application/pdf'));
    expect(file.outcome).toBe('recorded');
    const invoice = await asOwner((tx) => getIncoming(tx, file.incomingId ?? ''));
    expect(invoice?.xmlSha256).toBe(createHash('sha256').update(inner).digest('hex'));
    expect(invoice?.file.sha256).toBe(createHash('sha256').update(pdf).digest('hex'));
  });

  it('refuses with a code what is not an invoice, and records nothing', async () => {
    start();
    const cases: [Buffer, string, string][] = [
      [
        Buffer.from('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>'),
        'application/xml',
        'xml_doctype',
      ],
      [Buffer.from(`<a>${randomUUID()}</a>`), 'application/xml', 'not_an_invoice'],
      [
        pdfFile([{ texts: [{ text: randomUUID(), x: 10, y: 10 }] }]),
        'application/pdf',
        'pdf_no_xml',
      ],
    ];
    for (const [bytes, mime, code] of cases) {
      const file = await settled(await upload(bytes, mime));
      expect(file).toMatchObject({ outcome: 'refused', code, incomingId: null });
    }
  });

  it('records the same seller and number once, and says what differs', async () => {
    start();
    const number = `DUP-${randomUUID().slice(0, 8)}`;
    const first = await settled(await upload(await xml({ number })));
    // The same invoice in the other syntax: same content, other bytes.
    const sameAsUbl = await settled(await upload(await xml({ number }, 'UBL')));
    expect(sameAsUbl).toMatchObject({
      outcome: 'duplicate',
      incomingId: first.incomingId,
      differences: ['content'],
    });
    const changed = await xml({
      number,
      payment: { meansCode: '58', iban: OTHER_IBAN },
    });
    const fraud = await settled(await upload(changed));
    expect(fraud).toMatchObject({
      outcome: 'duplicate',
      differences: ['iban'],
      otherIban: OTHER_IBAN,
    });
    const repeats = await asOwner((tx) => listIncomingRepeats(tx, first.incomingId ?? ''));
    expect(repeats).toHaveLength(2);
    expect(SUPPLIER_IBAN).not.toBe(OTHER_IBAN);
    const count = await sql(
      env.migratorUrl,
      'SELECT 1 FROM incoming_invoices WHERE tenant_id = $1 AND invoice_number = $2',
      [tenant.tenantId, number],
    );
    expect(count.rowCount).toBe(1);
  });

  it('two files with the same number at the same time give one record', async () => {
    const number = `RACE-${randomUUID().slice(0, 8)}`;
    const ids = [await upload(await xml({ number })), await upload(await xml({ number }, 'UBL'))];
    start();
    const outcomes = (await Promise.all(ids.map(settled))).map((f) => f.outcome).sort();
    expect(outcomes).toEqual(['duplicate', 'recorded']);
  });

  /** One invoice of a seller of its own, received and settled. */
  async function from(seller: string, iban: string, change: Record<string, unknown> = {}) {
    const bytes = await xml({
      seller: {
        name: seller,
        address: { street: 'Weg 1', postalCode: '24937', city: 'Flensburg', country: 'DE' },
        taxRegistrationId: '22/815/08154',
      },
      payment: { meansCode: '58', iban },
      ...change,
    });
    const file = await settled(await upload(bytes));
    const invoice = await asOwner((tx) => getIncoming(tx, file.incomingId ?? ''));
    if (!invoice) throw new Error('not recorded');
    return invoice;
  }
  const codes = (i: { warnings: readonly { code: string }[] }) => i.warnings.map((w) => w.code);

  it('warns about a changed IBAN, again on the next one, and no more once a person confirmed it', async () => {
    start();
    const seller = `Kontowechsel ${randomUUID().slice(0, 8)} GmbH`;
    expect(codes(await from(seller, SUPPLIER_IBAN))).toEqual(['first_from_seller']);
    const changed = await from(seller, OTHER_IBAN);
    expect(changed.warnings).toEqual([
      { code: 'bank_changed', detail: { previous: SUPPLIER_IBAN, current: OTHER_IBAN } },
    ]);
    expect(codes(await from(seller, OTHER_IBAN))).toEqual(['bank_changed']);
    await asOwner((tx) => setIncomingStatus(tx, changed.id, 'check', { bankConfirmed: true }));
    expect(codes(await from(seller, OTHER_IBAN))).toEqual([]);
    expect(codes(await from(seller, SUPPLIER_IBAN))).toEqual(['bank_changed']);
  });

  it('compares the buyer with the company master data', async () => {
    await sql(
      env.migratorUrl,
      'INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2)',
      [
        tenant.tenantId,
        JSON.stringify({
          seller: {
            name: 'Andere Firma GmbH',
            address: { street: 'Weg 2', postalCode: '10115', city: 'Berlin', country: 'DE' },
            vatId: 'DE987654328',
          },
          payment: { meansCode: '58', iban: SUPPLIER_IBAN },
        }),
      ],
    );
    start();
    expect(codes(await from(`Käufer ${randomUUID().slice(0, 8)} GmbH`, SUPPLIER_IBAN))).toEqual([
      'first_from_seller',
      'buyer_name_differs',
      'buyer_vat_differs',
    ]);
  });

  it('two first invoices of a seller arriving together: one of them knows about the other', async () => {
    const seller = `Gleichzeitig ${randomUUID().slice(0, 8)} GmbH`;
    start();
    const both = await Promise.all([from(seller, SUPPLIER_IBAN), from(seller, OTHER_IBAN)]);
    const all = both
      .flatMap(codes)
      .filter((c) => c !== 'buyer_name_differs' && c !== 'buyer_vat_differs');
    expect(all.sort()).toEqual(['bank_changed', 'first_from_seller']);
  });

  it('puts received files into the GoBD export, in their own folder with an index, byte for byte', async () => {
    const other = await seedTenant('Export Eingang GmbH');
    const own = tenant;
    tenant = other;
    try {
      start();
      const number = 'EXP-1';
      const inner = await xml({ number });
      const pdf = pdfFile([{ texts: [] }], {
        attachments: [{ name: 'factur-x.xml', data: inner }],
      });
      const first = await settled(await upload(pdf, 'application/pdf'));
      const second = await xml({ number, payment: { meansCode: '58', iban: OTHER_IBAN } });
      await settled(await upload(second));
      const exportId = await asOwner((tx) =>
        requestExport(tx, { kind: 'gobd', from: '2026-01-01', to: '2026-12-31' }),
      );
      let row:
        { status: string; storage_key: string | null; last_error: string | null } | undefined;
      await waitFor(
        async () => {
          row = (
            await sql<NonNullable<typeof row>>(
              env.migratorUrl,
              'SELECT status, storage_key, last_error FROM exports WHERE id = $1',
              [exportId],
            )
          ).rows[0];
          return row?.status === 'ready' || row?.status === 'failed';
        },
        20_000,
        'the export',
      );
      expect(row?.last_error ?? null).toBeNull();
      const members = await inspectZipFile(
        keyPath(root, row?.storage_key ?? ''),
        EXPORT_ZIP_LIMITS,
      );
      const at = `eingang/${first.incomingId ?? ''}`;
      const bytesOf = (name: string) => members.find((m) => m.name === name)?.bytes;
      expect(bytesOf(`${at}/original.pdf`)?.equals(pdf)).toBe(true);
      expect(bytesOf(`${at}/rechnung.xml`)?.equals(inner)).toBe(true);
      expect(bytesOf(`${at}/weitere-datei-1.xml`)?.equals(second)).toBe(true);
      expect(bytesOf('eingang/index.csv')?.toString('utf8')).toContain('Mehlwerk Nord GmbH;EXP-1');
      const manifest = JSON.parse(bytesOf('manifest.json')?.toString('utf8') ?? '{}') as {
        files: Record<string, string>;
      };
      for (const member of members.filter((m) => m.name !== 'manifest.json')) {
        expect(manifest.files[member.name], member.name).toBe(
          createHash('sha256').update(member.bytes).digest('hex'),
        );
      }
    } finally {
      tenant = own;
    }
  });

  it('keeps the invoice when the validator is down, and says unavailable after the last attempt', async () => {
    start(down, 0);
    const file = await settled(await upload(await xml()));
    expect(file.outcome).toBe('recorded');
    const verdict = await validated(file.incomingId ?? '');
    expect(verdict).toMatchObject({ verdict: 'unavailable', reportStorageKey: null });
    expect((await asOwner((tx) => getIncoming(tx, file.incomingId ?? '')))?.verdict).toBe(
      'unavailable',
    );
  });
});
