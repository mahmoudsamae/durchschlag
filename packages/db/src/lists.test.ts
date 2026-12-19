import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDb, type Tx } from './db.js';
import { insertInvoice } from './invoices.js';
import { findDuplicateInvoices, listInvoices } from './lists.js';
import { asRole, sampleDraft, seedWorld, type World } from './test-support/seed.js';

const env = inject('db');
const db = createDb(env.appUrl);
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await db.close();
});

const asA = <T>(fn: (tx: Tx) => Promise<T>) =>
  db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, fn);

describe('invoice list keyset', () => {
  it('walks every page of the original snapshot without skip or repeat', async () => {
    const original: string[] = [];
    await asA(async (tx) => {
      for (let i = 0; i < 55; i += 1)
        original.push(await insertInvoice(tx, sampleDraft(`Liste ${String(i)}`)));
    });
    const seen: string[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await asA((tx) =>
        listInvoices(tx, { sort: 'date', dir: 'desc', ...(after ? { after } : {}) }),
      );
      seen.push(...page.rows.map((r) => r.id));
      if (!page.next) break;
      after = page.next;
      await asRole(
        env.migratorUrl,
        `INSERT INTO invoices (tenant_id, id, document_type, draft) VALUES ($1, $2, '380', $3)`,
        [w.tenantA, randomUUID(), sampleDraft('Neu dazwischen')],
      );
    }
    for (const id of original) expect(seen.filter((x) => x === id)).toHaveLength(1);
  });

  it('does not return another tenant’s invoices', async () => {
    const page = await asA((tx) => listInvoices(tx, {}));
    expect(page.rows.some((r) => r.id === w.invoiceB)).toBe(false);
    expect(page.rows.some((r) => r.id === w.invoiceA)).toBe(true);
  });

  it('warns about the same printed number and buyer, never about another tenant', async () => {
    const first = await asA((tx) => insertInvoice(tx, sampleDraft('Dublette GmbH')));
    const second = await asA((tx) => insertInvoice(tx, sampleDraft('Dublette GmbH')));
    await asRole(
      env.migratorUrl,
      `UPDATE invoices SET printed_number = 'PRINTED-DUP' WHERE id = ANY ($1::uuid[])`,
      [[first, second]],
    );
    const hits = await asA((tx) => findDuplicateInvoices(tx, first));
    expect(hits.some((h) => h.id === second && h.reason === 'printed_number')).toBe(true);
    expect(hits.some((h) => h.id === w.invoiceB)).toBe(false);
  });
});
