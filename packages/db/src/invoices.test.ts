import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDb, type Tx } from './db.js';
import { getInvoice, InvalidDraftError, insertInvoice } from './invoices.js';
import { asRole, sampleDraft, seedWorld, type World } from './test-support/seed.js';

// The draft column holds what the review screen edits; it is validated with InvoiceDraftSchema of packages/core
// on the way in AND on the way out (the database only checks that it is a JSON object).
const env = inject('db');
const db = createDb(env.appUrl);
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await db.close();
});

const asOwnerA = <T>(fn: (tx: Tx) => Promise<T>) =>
  db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, fn);
const countInvoices = async () =>
  Number(
    (
      await asRole<{ n: string }>(
        env.migratorUrl,
        'SELECT count(*) AS n FROM invoices WHERE tenant_id = $1',
        [w.tenantA],
      )
    ).rows[0]?.n,
  );

describe('insertInvoice', () => {
  it('stores a valid draft for the tenant of the context and reads it back', async () => {
    const draft = sampleDraft();
    const id = await asOwnerA((tx) => insertInvoice(tx, draft));
    const record = await asOwnerA((tx) => getInvoice(tx, id));
    expect(record).not.toBeNull();
    expect(record?.tenantId).toBe(w.tenantA);
    expect(record?.status).toBe('uploaded');
    expect(record?.failedOrigin).toBeNull();
    expect(record?.documentType).toBe('380');
    expect(record?.draft?.buyer.name).toBe('Café Beispiel GmbH');
    expect(record?.draft?.lines[0]?.unitPrice).toBe('4.50');
    expect(record?.totals).toBeNull();
    expect(record?.invoiceNumber).toBeNull();
  });

  it.each([
    ['seller identity in the draft', { ...sampleDraft(), seller: { name: 'X' } }],
    [
      'payment details in the draft',
      { ...sampleDraft(), payment: { meansCode: '58', iban: 'DE89370400440532013000' } },
    ],
    ['no lines', { ...sampleDraft(), lines: [] }],
    [
      'a float amount',
      {
        ...sampleDraft(),
        allowances: [{ amount: 5.5, reason: 'x', vat: { category: 'S', rate: '7' } }],
      },
    ],
    ['not an object', 'Roggenbrot'],
  ])('rejects %s before any SQL runs', async (_label, draft) => {
    const before = await countInvoices();
    await expect(asOwnerA((tx) => insertInvoice(tx, draft))).rejects.toBeInstanceOf(
      InvalidDraftError,
    );
    expect(await countInvoices()).toBe(before);
  });
});

describe('getInvoice', () => {
  it('returns null for an invoice of another tenant', async () => {
    expect(await asOwnerA((tx) => getInvoice(tx, w.invoiceB))).toBeNull();
  });

  it('returns totals as integer cents (numbers), not as strings', async () => {
    await asRole(
      env.migratorUrl,
      `UPDATE invoices SET line_total = 23500, allowance_total = 500, charge_total = 0, tax_exclusive = 23000,
              tax_total = 2630, tax_inclusive = 25630, prepaid = 0, rounding_amount = 0, payable = 25630
        WHERE id = $1`,
      [w.invoiceA],
    );
    const record = await asOwnerA((tx) => getInvoice(tx, w.invoiceA));
    expect(record?.totals).toEqual({
      lineTotal: 23500,
      allowanceTotal: 500,
      chargeTotal: 0,
      taxExclusive: 23000,
      taxTotal: 2630,
      taxInclusive: 25630,
      prepaid: 0,
      roundingAmount: 0,
      payable: 25630,
    });
  });

  it('refuses a stored draft that no longer matches the contract (validated on read, too)', async () => {
    await asRole(
      env.migratorUrl,
      `UPDATE invoices SET draft = '{"documentType": "380"}' WHERE id = $1`,
      [w.invoiceA],
    );
    await expect(asOwnerA((tx) => getInvoice(tx, w.invoiceA))).rejects.toBeInstanceOf(
      InvalidDraftError,
    );
  });

  it('rejects an id that is not a UUID', async () => {
    await expect(asOwnerA((tx) => getInvoice(tx, 'not-a-uuid'))).rejects.toThrow(/UUID/);
  });
});
