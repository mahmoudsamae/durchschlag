import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { resolveSession } from './auth.js';
import { createDb, type Tx } from './db.js';
import { finishDemoSeed, startDemo } from './demo.js';
import { insertInvoice } from './invoices.js';
import { dashboardStats, findDuplicateInvoices, LIST_PAGE_SIZE, listInvoices } from './lists.js';
import { frozenColumns, insertAs } from './test-support/invoices.js';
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
    // Both companies have more than one page, on the same dates, so a leak would mix into every page. Every page is
    // read and compared with the exact set: no invoice of B, and none of A missing, in both directions.
    const own = await seedWorld(env.migratorUrl);
    const perTenant = LIST_PAGE_SIZE + 5;
    for (const tenantId of [own.tenantA, own.tenantB])
      await asRole(
        env.migratorUrl,
        `INSERT INTO invoices (tenant_id, document_type, draft)
         SELECT $1, '380', jsonb_set($2::jsonb, '{issueDate}', to_jsonb((date '2026-01-01' + n)::text))
           FROM generate_series(1, $3::int) n`,
        [tenantId, sampleDraft('Gleiche Tage'), perTenant],
      );
    const idsOf = async (tenantId: string) =>
      (
        await asRole<{ id: string }>(
          env.migratorUrl,
          'SELECT id FROM invoices WHERE tenant_id = $1',
          [tenantId],
        )
      ).rows.map((r) => r.id);
    const expected = await idsOf(own.tenantA);
    const foreign = new Set(await idsOf(own.tenantB));
    expect([expected.length, foreign.size]).toEqual([perTenant + 1, perTenant + 1]);

    for (const dir of ['desc', 'asc'] as const) {
      const seen: string[] = [];
      let after: string | undefined;
      do {
        const cursor: string | undefined = after;
        const page = await db.withTenant({ tenantId: own.tenantA, userId: own.ownerA }, (tx) =>
          listInvoices(tx, { sort: 'date', dir, ...(cursor ? { after: cursor } : {}) }),
        );
        seen.push(...page.rows.map((r) => r.id));
        after = page.next ?? undefined;
      } while (after);
      expect(seen.filter((id) => foreign.has(id))).toEqual([]);
      expect(seen.sort()).toEqual([...expected].sort());
    }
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

describe('dashboard month figures', () => {
  async function freshTenant(): Promise<{ tenant: string; owner: string }> {
    const tenant = randomUUID();
    const owner = randomUUID();
    await asRole(env.migratorUrl, 'INSERT INTO tenants (id, name) VALUES ($1, $2)', [
      tenant,
      'Dashboard',
    ]);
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
    return { tenant, owner };
  }

  /** A frozen invoice finalized now: the row, its totals (gross in cents) and the audit entry the figures read. */
  async function finalizedNow(
    tenant: string,
    number: string,
    documentType: '380' | '381',
    status: 'finalized' | 'sent' | 'cancelled',
    grossCents: number,
    cancelledBy?: string,
  ): Promise<string> {
    const id = await insertAs(env.migratorUrl, tenant, {
      // status, number, year, artifacts_status and the seller snapshot of a frozen invoice
      ...frozenColumns(status === 'sent' ? 'sent' : 'finalized', number),
      document_type: documentType,
      status,
      ...(cancelledBy ? { cancelled_by_invoice_id: cancelledBy } : {}),
      line_total: grossCents,
      allowance_total: 0,
      charge_total: 0,
      tax_exclusive: grossCents,
      tax_total: 0,
      tax_inclusive: grossCents,
      prepaid: 0,
      rounding_amount: 0,
      payable: grossCents,
    });
    await asRole(
      env.migratorUrl,
      `SELECT app.audit_append($1, 'invoice.finalized', 'invoice', $2, jsonb_build_object('type', $3::text))`,
      [tenant, id, documentType],
    );
    return id;
  }

  it('subtracts corrections: a cancelled invoice and its correction net to zero', async () => {
    const { tenant, owner } = await freshTenant();
    // The data of the polish 14 dev run: RE-0001 to RE-0004, RE-0002 cancelled by RK-0001 (both 615,94 €).
    await finalizedNow(tenant, 'RE-2026-0001', '380', 'finalized', 20_865);
    // The correction exists before the cancelled invoice can point at it.
    const correction = await finalizedNow(tenant, 'RK-2026-0001', '381', 'finalized', 61_594);
    await finalizedNow(tenant, 'RE-2026-0002', '380', 'cancelled', 61_594, correction);
    await finalizedNow(tenant, 'RE-2026-0003', '380', 'finalized', 36_218);
    await finalizedNow(tenant, 'RE-2026-0004', '380', 'sent', 71_626);
    const stats = await db.withTenant({ tenantId: tenant, userId: owner }, dashboardStats);
    // 208,65 + 615,94 + 362,18 + 716,26 - 615,94 = 1.287,09 (not 2.518,97, which adds the correction)
    expect(stats.finalizedGrossCents).toBe(128_709);
    expect(stats.finalizedCount).toBe(4);
    expect(stats.correctionCount).toBe(1);
  });

  it('the processing time leaves out corrections', async () => {
    const { tenant, owner } = await freshTenant();
    await finalizedNow(tenant, 'RE-2026-0001', '380', 'finalized', 100);
    await finalizedNow(tenant, 'RK-2026-0001', '381', 'finalized', 100);
    const stats = await db.withTenant({ tenantId: tenant, userId: owner }, dashboardStats);
    expect(stats.processedCount).toBe(1);
    expect(stats.avgUploadToFinalizedMs).toBeGreaterThanOrEqual(0);
  });

  it('in a sandbox only the invoices of the visitor count, not the prepared ones', async () => {
    const session = randomBytes(32);
    await db.withAnonymous((tx) =>
      startDemo(tx, {
        tokenHash: randomBytes(32),
        ipBucket: `d:${randomUUID()}`,
        sessionHash: session,
        previousHash: null,
        companyName: 'Bäckerei Muster GmbH',
        maxLive: 100_000,
      }),
    );
    const box = await db.withAnonymous((tx) => resolveSession(tx, session, 3600));
    const context = { tenantId: box?.tenantId ?? '', userId: box?.userId ?? '' };
    for (const n of [1, 2, 3])
      await finalizedNow(context.tenantId, `RE-2026-000${String(n)}`, '380', 'finalized', 100);
    await db.withTenant(context, (tx) => finishDemoSeed(tx, { invoices: 3, incomplete: false }));
    expect((await db.withTenant(context, dashboardStats)).processedCount).toBe(0);
    await finalizedNow(context.tenantId, 'RE-2026-0004', '380', 'finalized', 100);
    const stats = await db.withTenant(context, dashboardStats);
    expect(stats).toMatchObject({ processedCount: 1, finalizedCount: 4 });
  });

  it('shows zeros for a month without finalized invoices', async () => {
    const { tenant, owner } = await freshTenant();
    const stats = await db.withTenant({ tenantId: tenant, userId: owner }, dashboardStats);
    expect(stats).toMatchObject({ finalizedGrossCents: 0, finalizedCount: 0, correctionCount: 0 });
  });
});
