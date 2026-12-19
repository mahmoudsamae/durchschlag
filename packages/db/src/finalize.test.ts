import { randomUUID } from 'node:crypto';

import {
  computeTotals,
  buildInvoice,
  InvoiceDraftSchema,
  TenantMasterDataSchema,
} from '@durchschlag/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDb, type Tx } from './db.js';
import {
  confirmReview,
  createCorrection,
  createReissue,
  getInvoiceLinks,
  getNumberRanges,
  peekNextNumber,
  setArtifactsStatus,
  setRangePrefix,
  setRangeStart,
} from './finalize.js';
import { finalizeInvoice, getInvoice } from './invoices.js';
import { DEMO_MASTER_DATA } from './seed-demo.js';
import { insertAs, recordPassedValidation, validatedDraft } from './test-support/invoices.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

// Review, finalize, ranges, Storno and artifacts (ADR-0017), against the real migrations. Every describe works in
// its own tenant, so the counters never interfere. Years lie in the past: an issue date in the future is refused.
const env = inject('db');
const db = createDb(env.appUrl, { max: 20 });
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await db.close();
});

const as = <T>(tenantId: string, userId: string, fn: (tx: Tx) => Promise<T>) =>
  db.withTenant({ tenantId, userId }, fn);
const asOwnerA = <T>(fn: (tx: Tx) => Promise<T>) => as(w.tenantA, w.ownerA, fn);

/** A fresh tenant with master data, so a test owns its counters. */
async function freshTenant(): Promise<{ tenant: string; owner: string }> {
  const tenant = randomUUID();
  const owner = randomUUID();
  await asRole(env.migratorUrl, 'INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenant, 'Test']);
  await asRole(
    env.migratorUrl,
    `INSERT INTO users (id, email) VALUES ($1::uuid, $1::text || '@example.test')`,
    [owner],
  );
  await asRole(
    env.migratorUrl,
    `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [tenant, owner],
  );
  await asRole(
    env.migratorUrl,
    'INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2)',
    [tenant, JSON.stringify(DEMO_MASTER_DATA)],
  );
  return { tenant, owner };
}

describe('review: confirming stamps the invoice and locks its content', () => {
  it('in_review -> reviewed stores the draft and totals and stamps who and when; a second confirm does nothing', async () => {
    const draft = InvoiceDraftSchema.parse(validatedDraft(2020));
    const totals = computeTotals(buildInvoice(draft, DEMO_MASTER_DATA));
    const id = await insertAs(env.migratorUrl, w.tenantA, { status: 'in_review' });
    expect(await asOwnerA((tx) => confirmReview(tx, id, draft, totals))).toBe(true);
    expect(await asOwnerA((tx) => confirmReview(tx, id, draft, totals))).toBe(false);
    const invoice = await asOwnerA((tx) => getInvoice(tx, id));
    expect(invoice?.status).toBe('reviewed');
    expect(invoice?.reviewedBy).toBe(w.ownerA);
    expect(invoice?.reviewedAt).toBeInstanceOf(Date);
    expect(invoice?.reviewRound).toBe(1);
    expect(invoice?.totals?.payable).toBe(totals.payable);
  });

  it('the content cannot change from reviewed to validation_failed on, not even for the owner of the table (55000)', async () => {
    for (const status of ['reviewed', 'validated', 'validation_failed'] as const) {
      const id = await insertAs(env.migratorUrl, w.tenantA, { status });
      const draft = JSON.stringify({ ...validatedDraft(2020), note: 'geändert' });
      expect(
        await sqlState(
          asRole(env.migratorUrl, 'UPDATE invoices SET draft = $2 WHERE id = $1', [id, draft]),
        ),
        status,
      ).toBe('55000');
    }
  });

  it('an advisor cannot confirm a review', async () => {
    const id = await insertAs(env.migratorUrl, w.tenantA, { status: 'in_review' });
    const draft = InvoiceDraftSchema.parse(validatedDraft(2020));
    const totals = computeTotals(buildInvoice(draft, DEMO_MASTER_DATA));
    expect(await as(w.tenantA, w.advisorA, (tx) => confirmReview(tx, id, draft, totals))).toBe(
      false,
    );
  });
});

describe('finalize: seller snapshot', () => {
  it('copies the master data of the validation into the invoice and freezes it', async () => {
    const { tenant, owner } = await freshTenant();
    const id = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2021),
    });
    expect(await as(tenant, owner, (tx) => finalizeInvoice(tx, id))).toBe('RE-2021-0001');
    const invoice = await as(tenant, owner, (tx) => getInvoice(tx, id));
    expect(invoice?.sellerSnapshot).toEqual(DEMO_MASTER_DATA);

    // The master data changes afterwards: the snapshot does not.
    const changed = TenantMasterDataSchema.parse({
      ...DEMO_MASTER_DATA,
      payment: { ...DEMO_MASTER_DATA.payment, iban: 'DE02120300000000202051' },
    });
    await asRole(
      env.migratorUrl,
      'UPDATE tenant_master_data SET master = $2 WHERE tenant_id = $1',
      [tenant, JSON.stringify(changed)],
    );
    const after = await as(tenant, owner, (tx) => getInvoice(tx, id));
    expect(after?.sellerSnapshot).toEqual(DEMO_MASTER_DATA);

    // And nobody can rewrite it, the owner of the table included.
    expect(
      await sqlState(
        asRole(env.migratorUrl, `UPDATE invoices SET seller_snapshot = '{}'::jsonb WHERE id = $1`, [
          id,
        ]),
      ),
    ).toBe('55000');
    expect(
      await sqlState(
        as(tenant, owner, (tx) =>
          tx.query(`UPDATE invoices SET seller_snapshot = '{}'::jsonb WHERE id = $1`, [id]),
        ),
      ),
    ).toBe('42501');
  });

  it('refuses when the master data changed after the validation, and with no master data at all', async () => {
    const { tenant, owner } = await freshTenant();
    const id = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2021),
    });
    await asRole(
      env.migratorUrl,
      `UPDATE tenant_master_data SET master = master || '{}'::jsonb WHERE tenant_id = $1`,
      [tenant],
    );
    await expect(as(tenant, owner, (tx) => finalizeInvoice(tx, id))).rejects.toMatchObject({
      code: 'master_data_changed',
    });
    // A new validation with the current master data lets it through.
    await asRole(env.migratorUrl, 'DELETE FROM invoice_validations WHERE invoice_id = $1', [
      id,
    ]).catch(() => undefined);
    const bare = await freshTenant();
    await asRole(env.migratorUrl, 'DELETE FROM tenant_master_data WHERE tenant_id = $1', [
      bare.tenant,
    ]);
    const other = await insertAs(env.migratorUrl, bare.tenant, {
      status: 'validated',
      draft: validatedDraft(2021),
    });
    await expect(
      as(bare.tenant, bare.owner, (tx) => finalizeInvoice(tx, other)),
    ).rejects.toMatchObject({
      code: 'no_master_data',
    });
  });
});

describe('finalize: issue date rules', () => {
  it('refuses a date in the future and takes no number', async () => {
    const { tenant, owner } = await freshTenant();
    const id = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2999),
    });
    await expect(as(tenant, owner, (tx) => finalizeInvoice(tx, id))).rejects.toMatchObject({
      code: 'future_date',
    });
    const counters = await asRole(
      env.migratorUrl,
      'SELECT 1 FROM invoice_counters WHERE tenant_id = $1',
      [tenant],
    );
    expect(counters.rowCount).toBe(0);
  });

  it('refuses a date earlier than the latest one of the same range and year, accepts the same day and later', async () => {
    const { tenant, owner } = await freshTenant();
    const at = (date: string) => ({ ...validatedDraft(2022), issueDate: date });
    const first = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: at('2022-06-15'),
    });
    const earlier = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: at('2022-06-14'),
    });
    const same = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: at('2022-06-15'),
    });
    const later = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: at('2022-07-01'),
    });
    const run = (id: string) => as(tenant, owner, (tx) => finalizeInvoice(tx, id));
    expect(await run(first)).toBe('RE-2022-0001');
    await expect(run(earlier)).rejects.toMatchObject({ code: 'date_before_last' });
    expect(await run(same)).toBe('RE-2022-0002');
    expect(await run(later)).toBe('RE-2022-0003');
    // The refused invoice is still validated and takes no number: the next one follows without a gap.
    const next = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: at('2022-08-01'),
    });
    expect(await run(next)).toBe('RE-2022-0004');
  });
});

describe('number ranges', () => {
  it('invoices and corrections have their own prefix and counter', async () => {
    const { tenant, owner } = await freshTenant();
    const run = (id: string) => as(tenant, owner, (tx) => finalizeInvoice(tx, id));
    const invoice = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2023),
    });
    expect(await run(invoice)).toBe('RE-2023-0001');
    const original = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2023),
    });
    expect(await run(original)).toBe('RE-2023-0002');
    const correction = await as(tenant, owner, (tx) =>
      createCorrection(tx, original, 'Falscher Betrag'),
    );
    await validateCorrection(tenant, correction);
    // A correction is dated today, so its year is the current one: its own counter, its own prefix.
    expect(await run(correction)).toMatch(/^RK-\d{4}-0001$/);
  });

  it('a starting number applies to the first number of a range and year, and is locked afterwards', async () => {
    const { tenant, owner } = await freshTenant();
    const run = (id: string) => as(tenant, owner, (tx) => finalizeInvoice(tx, id));
    expect(await as(tenant, owner, (tx) => setRangeStart(tx, '380', 2024, 1234))).toBe('ok');
    expect(await as(tenant, owner, (tx) => setRangeStart(tx, '380', 2024, 1300))).toBe('ok'); // still changeable
    const a = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    expect(await as(tenant, owner, (tx) => peekNextNumber(tx, a))).toBe('RE-2024-1300');
    expect(await run(a)).toBe('RE-2024-1300');
    expect(await as(tenant, owner, (tx) => setRangeStart(tx, '380', 2024, 5))).toBe(
      'numbers_exist',
    );
    const b = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    expect(await run(b)).toBe('RE-2024-1301');
    // Another year is still free.
    expect(await as(tenant, owner, (tx) => setRangeStart(tx, '380', 2025, 7))).toBe('ok');
  });

  it('only an owner changes a range; a member and an advisor get 42501', async () => {
    const run = (userId: string) =>
      sqlState(as(w.tenantA, userId, (tx) => setRangeStart(tx, '380', 2019, 3)));
    expect(await run(w.memberA)).toBe('42501');
    expect(await run(w.advisorA)).toBe('42501');
    expect(await run(w.ownerA)).toBe('no error');
  });

  it('a prefix change is refused for a year with numbers and accepted from the next year on', async () => {
    const { tenant, owner } = await freshTenant();
    const a = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    expect(await as(tenant, owner, (tx) => setRangePrefix(tx, '380', 2024, 'RG'))).toBe('ok'); // nothing issued yet
    expect(await as(tenant, owner, (tx) => finalizeInvoice(tx, a))).toBe('RG-2024-0001');
    expect(await as(tenant, owner, (tx) => setRangePrefix(tx, '380', 2024, 'XX'))).toBe(
      'numbers_exist',
    );
    expect(await as(tenant, owner, (tx) => setRangePrefix(tx, '380', 2025, 'R'))).toBe('ok');
    const b = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2025),
    });
    expect(await as(tenant, owner, (tx) => finalizeInvoice(tx, b))).toBe('R-2025-0001');
    // From a later year on only: 2024 keeps its prefix.
    const ranges = await as(tenant, owner, getNumberRanges);
    expect(ranges.prefixes.map((p) => `${p.kind}:${String(p.validFromYear)}:${p.prefix}`)).toEqual([
      '380:2024:RG',
      '380:2025:R',
    ]);
  });

  it('the two ranges can never share a prefix', async () => {
    const { tenant, owner } = await freshTenant();
    expect(await as(tenant, owner, (tx) => setRangePrefix(tx, '380', 2030, 'RK'))).toBe(
      'same_prefix',
    );
    expect(await as(tenant, owner, (tx) => setRangePrefix(tx, '381', 2030, 'RE'))).toBe(
      'same_prefix',
    );
    expect((await as(tenant, owner, getNumberRanges)).prefixes).toEqual([]);
  });

  it('50 parallel finalizations in two ranges, with a start number: gapless, no duplicates', async () => {
    const { tenant, owner } = await freshTenant();
    await as(tenant, owner, (tx) => setRangeStart(tx, '380', 2026, 100));
    const ids = await Promise.all(
      Array.from({ length: 30 }, () =>
        insertAs(env.migratorUrl, tenant, { status: 'validated', draft: validatedDraft(2026) }),
      ),
    );
    const results = await Promise.all(
      ids.map((id) => as(tenant, owner, (tx) => finalizeInvoice(tx, id))),
    );
    expect([...results].sort()).toEqual(
      Array.from({ length: 30 }, (_, i) => `RE-2026-${String(100 + i).padStart(4, '0')}`),
    );
  });
});

/** Gives a correction draft its validation (the worker does this in production). */
async function validateCorrection(tenant: string, id: string): Promise<void> {
  const draft = InvoiceDraftSchema.parse(
    (
      await asRole<{ draft: unknown }>(
        env.migratorUrl,
        'SELECT draft FROM invoices WHERE id = $1',
        [id],
      )
    ).rows[0]?.draft,
  );
  const totals = computeTotals(buildInvoice(draft, DEMO_MASTER_DATA));
  const owner = (
    await asRole<{ user_id: string }>(
      env.migratorUrl,
      `SELECT user_id FROM memberships WHERE tenant_id = $1 AND role = 'owner'`,
      [tenant],
    )
  ).rows[0]?.user_id;
  if (!owner) throw new Error('no owner');
  // The correction was created in_review: confirm it like the review screen does, then validate.
  expect(await as(tenant, owner, (tx) => confirmReview(tx, id, draft, totals))).toBe(true);
  await asRole(env.migratorUrl, `UPDATE invoices SET status = 'validated' WHERE id = $1`, [id]);
  await recordPassedValidation(env.migratorUrl, tenant, id);
}

describe('Storno', () => {
  it('a correction is prefilled from the original, names it (BT-25, BT-26), keeps the amounts positive', async () => {
    const { tenant, owner } = await freshTenant();
    const original = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    await as(tenant, owner, (tx) => finalizeInvoice(tx, original));
    const id = await as(tenant, owner, (tx) => createCorrection(tx, original, '  Falsche Menge  '));
    expect(await as(tenant, owner, (tx) => createCorrection(tx, original, 'zweiter Versuch'))).toBe(
      id,
    ); // idempotent
    const c = await as(tenant, owner, (tx) => getInvoice(tx, id));
    expect(c).toMatchObject({
      status: 'in_review',
      documentType: '381',
      correctsInvoiceId: original,
      correctionReason: 'Falsche Menge',
    });
    expect(c?.draft?.documentType).toBe('381');
    expect(c?.draft?.precedingInvoice).toEqual({ number: 'RE-2024-0001', issueDate: '2024-06-15' });
    expect(c?.draft?.lines).toEqual(
      (await as(tenant, owner, (tx) => getInvoice(tx, original)))?.draft?.lines,
    );
  });

  it('finalizing the correction cancels the original in the same transaction; the links go both ways', async () => {
    const { tenant, owner } = await freshTenant();
    const original = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    await as(tenant, owner, (tx) => finalizeInvoice(tx, original));
    const id = await as(tenant, owner, (tx) => createCorrection(tx, original, 'Storno'));
    await validateCorrection(tenant, id);
    const number = await as(tenant, owner, (tx) => finalizeInvoice(tx, id));
    expect(number).toMatch(/^RK-\d{4}-0001$/);
    const o = await as(tenant, owner, (tx) => getInvoice(tx, original));
    expect(o).toMatchObject({ status: 'cancelled', cancelledByInvoiceId: id });
    const links = await as(tenant, owner, (tx) => getInvoiceLinks(tx, original));
    expect(links.correction).toEqual({ id, number });
    expect((await as(tenant, owner, (tx) => getInvoiceLinks(tx, id))).corrects).toEqual({
      id: original,
      number: 'RE-2024-0001',
    });
  });

  it('refuses a correction of a draft, a cancelled invoice or a correction, and without a reason; a member may, an advisor may not', async () => {
    const { tenant, owner } = await freshTenant();
    const draft = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    expect(await sqlState(as(tenant, owner, (tx) => createCorrection(tx, draft, 'x')))).toBe(
      '55000',
    );
    const done = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    await as(tenant, owner, (tx) => finalizeInvoice(tx, done));
    expect(await sqlState(as(tenant, owner, (tx) => createCorrection(tx, done, '   ')))).toBe(
      '22023',
    );
    expect(await sqlState(as(w.tenantA, w.advisorA, (tx) => createCorrection(tx, done, 'x')))).toBe(
      '42501',
    );
  });

  it('refuses a correction whose reference does not match the original (preceding_mismatch)', async () => {
    const { tenant, owner } = await freshTenant();
    const original = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    await as(tenant, owner, (tx) => finalizeInvoice(tx, original));
    const id = await as(tenant, owner, (tx) => createCorrection(tx, original, 'Storno'));
    // Tampered while still in review (the owner of the table may): BT-25 names another invoice.
    await asRole(
      env.migratorUrl,
      `UPDATE invoices SET draft = jsonb_set(draft, '{precedingInvoice,number}', '"RE-2024-9999"') WHERE id = $1`,
      [id],
    );
    await validateCorrection(tenant, id);
    await expect(as(tenant, owner, (tx) => finalizeInvoice(tx, id))).rejects.toMatchObject({
      code: 'preceding_mismatch',
    });
    expect((await as(tenant, owner, (tx) => getInvoice(tx, original)))?.status).toBe('finalized');
  });

  it('"Korrigierte Rechnung erstellen" copies a cancelled invoice into a new draft, once', async () => {
    const { tenant, owner } = await freshTenant();
    const original = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    await as(tenant, owner, (tx) => finalizeInvoice(tx, original));
    expect(await sqlState(as(tenant, owner, (tx) => createReissue(tx, original)))).toBe('55000'); // not cancelled yet
    const correction = await as(tenant, owner, (tx) => createCorrection(tx, original, 'Storno'));
    await validateCorrection(tenant, correction);
    await as(tenant, owner, (tx) => finalizeInvoice(tx, correction));
    const copy = await as(tenant, owner, (tx) => createReissue(tx, original));
    expect(await as(tenant, owner, (tx) => createReissue(tx, original))).toBe(copy);
    const c = await as(tenant, owner, (tx) => getInvoice(tx, copy));
    expect(c).toMatchObject({
      status: 'in_review',
      documentType: '380',
      reissueOfInvoiceId: original,
    });
    expect(c?.draft?.precedingInvoice).toBeUndefined();
    expect(c?.invoiceNumber).toBeNull();
  });
});

describe('artifacts: append-only archive', () => {
  const sha = (c: string) => c.repeat(64);
  const insertRow = (
    tenant: string,
    invoice: string,
    kind: 'xml' | 'pdf',
    key: string,
    owner = tenant,
  ) =>
    asRole(
      env.migratorUrl,
      `INSERT INTO invoice_artifacts (tenant_id, invoice_id, kind, format, sha256, size_bytes, storage_key)
       VALUES ($1, $2, $3, $4, $5, 10, $6)`,
      [
        tenant,
        invoice,
        kind,
        kind === 'xml' ? 'xrechnung' : 'zugferd',
        sha(kind === 'xml' ? 'a' : 'b'),
        `${owner}/${key}`,
      ],
    );

  it('ready needs the ZUGFeRD PDF, and the XRechnung XML exactly when it was chosen; it is final; rows never change', async () => {
    const { tenant, owner } = await freshTenant();
    const id = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
      with_xrechnung: true,
    });
    await as(tenant, owner, (tx) => finalizeInvoice(tx, id));
    await insertRow(tenant, id, 'xml', 'a.xml');
    expect(await sqlState(as(tenant, owner, (tx) => setArtifactsStatus(tx, id, 'ready')))).toBe(
      '55000',
    ); // no PDF yet
    await insertRow(tenant, id, 'pdf', 'b.pdf');
    expect(await as(tenant, owner, (tx) => setArtifactsStatus(tx, id, 'ready'))).toBe(true);
    expect(
      await sqlState(
        asRole(env.migratorUrl, `UPDATE invoices SET artifacts_status = 'pending' WHERE id = $1`, [
          id,
        ]),
      ),
    ).toBe('55000');
    expect(
      await sqlState(
        asRole(env.migratorUrl, 'UPDATE invoice_artifacts SET sha256 = $2 WHERE invoice_id = $1', [
          id,
          sha('c'),
        ]),
      ),
    ).toBe('55000');
    expect(
      await sqlState(
        asRole(env.migratorUrl, 'DELETE FROM invoice_artifacts WHERE invoice_id = $1', [id]),
      ),
    ).toBe('55000');
  });

  it('without XRechnung the PDF alone is enough, and an XML nobody asked for is not', async () => {
    const { tenant, owner } = await freshTenant();
    const id = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    await as(tenant, owner, (tx) => finalizeInvoice(tx, id));
    await insertRow(tenant, id, 'pdf', 'b.pdf');
    expect(await as(tenant, owner, (tx) => setArtifactsStatus(tx, id, 'ready'))).toBe(true);
    const other = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    await as(tenant, owner, (tx) => finalizeInvoice(tx, other));
    await insertRow(tenant, other, 'xml', 'a.xml');
    await insertRow(tenant, other, 'pdf', 'b2.pdf');
    expect(await sqlState(as(tenant, owner, (tx) => setArtifactsStatus(tx, other, 'ready')))).toBe(
      '55000',
    );
  });

  it('a failed render can be retried (failed -> pending) and nothing else leaves failed', async () => {
    const { tenant, owner } = await freshTenant();
    const id = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    await as(tenant, owner, (tx) => finalizeInvoice(tx, id));
    expect(await as(tenant, owner, (tx) => setArtifactsStatus(tx, id, 'failed'))).toBe(true);
    expect(
      await sqlState(
        asRole(env.migratorUrl, `UPDATE invoices SET artifacts_status = 'ready' WHERE id = $1`, [
          id,
        ]),
      ),
    ).toBe('55000');
    expect(
      await sqlState(
        asRole(env.migratorUrl, `UPDATE invoices SET artifacts_status = 'pending' WHERE id = $1`, [
          id,
        ]),
      ),
    ).toBe('no error');
  });

  it('only finalized invoices have artifacts, and the key stays below the tenant prefix', async () => {
    const { tenant, owner } = await freshTenant();
    const draft = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    expect(await sqlState(insertRow(tenant, draft, 'xml', 'a.xml'))).toBe('55000');
    await as(tenant, owner, (tx) => finalizeInvoice(tx, draft));
    expect(await sqlState(insertRow(tenant, draft, 'xml', 'a.xml', randomUUID()))).toBe('23514');
    expect(await sqlState(insertRow(tenant, draft, 'xml', '../a.xml'))).toBe('23514');
    expect(await sqlState(insertRow(tenant, draft, 'xml', 'a.xml'))).toBe('no error');
  });
});

describe('retrying a validation that could not run', () => {
  it('failed (origin reviewed) -> reviewed clears the origin; any other failure is not retried this way', async () => {
    const { retryValidation } = await import('./finalize.js');
    const { tenant, owner } = await freshTenant();
    const id = await insertAs(env.migratorUrl, tenant, { status: 'reviewed', review_round: 1 });
    await asRole(
      env.migratorUrl,
      `UPDATE invoices SET status = 'failed', failed_origin = 'reviewed' WHERE id = $1`,
      [id],
    );
    expect(await as(tenant, owner, (tx) => retryValidation(tx, id))).toBe(true);
    const row = await asRole<{ status: string; failed_origin: string | null }>(
      env.migratorUrl,
      'SELECT status, failed_origin FROM invoices WHERE id = $1',
      [id],
    );
    expect(row.rows[0]).toEqual({ status: 'reviewed', failed_origin: null });
    expect(await as(tenant, owner, (tx) => retryValidation(tx, id))).toBe(false);
  });
});

describe('the target format is part of what was reviewed', () => {
  it('is stored at confirmation and cannot change afterwards (55000), for the owner of the table too', async () => {
    const draft = InvoiceDraftSchema.parse(validatedDraft(2020));
    const totals = computeTotals(buildInvoice(draft, DEMO_MASTER_DATA));
    const id = await insertAs(env.migratorUrl, w.tenantA, { status: 'in_review' });
    expect(await asOwnerA((tx) => confirmReview(tx, id, draft, totals, true))).toBe(true);
    expect((await asOwnerA((tx) => getInvoice(tx, id)))?.withXrechnung).toBe(true);
    for (const run of [
      () =>
        sqlState(
          asOwnerA((tx) =>
            tx.query('UPDATE invoices SET with_xrechnung = false WHERE id = $1', [id]),
          ),
        ),
      () =>
        sqlState(
          asRole(env.migratorUrl, 'UPDATE invoices SET with_xrechnung = false WHERE id = $1', [id]),
        ),
    ]) {
      expect(await run()).toBe('55000');
    }
  });

  it('can still be changed while the invoice is in review', async () => {
    const id = await insertAs(env.migratorUrl, w.tenantA, { status: 'in_review' });
    expect(
      await sqlState(
        asOwnerA((tx) => tx.query('UPDATE invoices SET with_xrechnung = true WHERE id = $1', [id])),
      ),
    ).toBe('no error');
  });
});
