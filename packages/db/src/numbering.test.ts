import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDb, type Tx } from './db.js';
import { finalizeInvoice } from './invoices.js';
import { insertAs, validatedDraft } from './test-support/invoices.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

// Invoice numbering at finalization (ADR-0005): unique per tenant, no gaps, no number for a draft, one number per
// invoice even when finalize is called many times at once.
const env = inject('db');
const db = createDb(env.appUrl, { max: 20 });
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await db.close();
});

const finalizeAs = (tenantId: string, userId: string, id: string) =>
  db.withTenant({ tenantId, userId }, (tx) => finalizeInvoice(tx, id));

async function counter(tenantId: string, year: number): Promise<number | null> {
  const r = await asRole<{ last_number: number }>(
    env.migratorUrl,
    'SELECT last_number FROM invoice_counters WHERE tenant_id = $1 AND year = $2',
    [tenantId, year],
  );
  return r.rows[0]?.last_number ?? null;
}

async function numberOf(id: string): Promise<{ invoice_number: string | null; status: string }> {
  const r = await asRole<{ invoice_number: string | null; status: string }>(
    env.migratorUrl,
    'SELECT invoice_number, status FROM invoices WHERE id = $1',
    [id],
  );
  const row = r.rows[0];
  if (row === undefined) throw new Error(`invoice ${id} not found`);
  return row;
}

const expectedNumbers = (year: number, n: number) =>
  Array.from({ length: n }, (_, i) => `RE-${String(year)}-${String(i + 1).padStart(4, '0')}`);

describe('concurrency', () => {
  it('2 tenants x 50 parallel finalizations: each tenant gets exactly 0001..0050, no duplicates, no gaps', async () => {
    const year = 2030;
    const make = (tenantId: string) =>
      Promise.all(
        Array.from({ length: 50 }, () =>
          insertAs(env.migratorUrl, tenantId, { status: 'validated', draft: validatedDraft(year) }),
        ),
      );
    const [idsA, idsB] = await Promise.all([make(w.tenantA), make(w.tenantB)]);

    const started = performance.now();
    const results = await Promise.all([
      ...idsA.map((id) => finalizeAs(w.tenantA, w.ownerA, id).then((n) => ({ tenant: 'A', n }))),
      ...idsB.map((id) => finalizeAs(w.tenantB, w.ownerB, id).then((n) => ({ tenant: 'B', n }))),
    ]);
    const ms = Math.round(performance.now() - started);

    for (const tenant of ['A', 'B']) {
      const numbers = results
        .filter((r) => r.tenant === tenant)
        .map((r) => r.n)
        .sort();
      expect(numbers, `tenant ${tenant}`).toEqual(expectedNumbers(year, 50));
    }
    expect(await counter(w.tenantA, year)).toBe(50);
    expect(await counter(w.tenantB, year)).toBe(50);
    console.log(`[numbering] 100 parallel finalizations (2 tenants x 50) took ${String(ms)} ms`);
  });

  it('10 parallel finalize calls on the SAME invoice: exactly one number, the counter moves by one', async () => {
    const year = 2031;
    const id = await insertAs(env.migratorUrl, w.tenantA, {
      status: 'validated',
      draft: validatedDraft(year),
    });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => finalizeAs(w.tenantA, w.ownerA, id)),
    );
    const numbers = results.filter((r) => r !== null);
    expect(numbers).toEqual([`RE-${String(year)}-0001`]);
    expect(results.filter((r) => r === null)).toHaveLength(9);
    expect(await counter(w.tenantA, year)).toBe(1);
    expect(await numberOf(id)).toEqual({
      invoice_number: `RE-${String(year)}-0001`,
      status: 'finalized',
    });
  });
});

describe('no gaps, no numbers for drafts', () => {
  it('a rollback after the number was taken gives that same number to the next finalization', async () => {
    const year = 2032;
    const first = await insertAs(env.migratorUrl, w.tenantA, {
      status: 'validated',
      draft: validatedDraft(year),
    });
    const second = await insertAs(env.migratorUrl, w.tenantA, {
      status: 'validated',
      draft: validatedDraft(year),
    });
    await expect(
      db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, async (tx: Tx) => {
        expect(await finalizeInvoice(tx, first)).toBe(`RE-${String(year)}-0001`);
        throw new Error('artifact generation failed');
      }),
    ).rejects.toThrow('artifact generation failed');
    expect(await numberOf(first)).toEqual({ invoice_number: null, status: 'validated' });
    expect(await counter(w.tenantA, year)).toBeNull();
    expect(await finalizeAs(w.tenantA, w.ownerA, second)).toBe(`RE-${String(year)}-0001`);
  });

  it('a new year starts a new counter at 0001; the old year continues', async () => {
    const before = await insertAs(env.migratorUrl, w.tenantA, {
      status: 'validated',
      draft: validatedDraft(2033),
    });
    const next = await insertAs(env.migratorUrl, w.tenantA, {
      status: 'validated',
      draft: validatedDraft(2034),
    });
    const again = await insertAs(env.migratorUrl, w.tenantA, {
      status: 'validated',
      draft: validatedDraft(2033),
    });
    expect(await finalizeAs(w.tenantA, w.ownerA, before)).toBe('RE-2033-0001');
    expect(await finalizeAs(w.tenantA, w.ownerA, next)).toBe('RE-2034-0001');
    expect(await finalizeAs(w.tenantA, w.ownerA, again)).toBe('RE-2033-0002');
  });

  it('an invoice that is not validated gets no number and takes none from the counter', async () => {
    const year = 2035;
    for (const status of ['uploaded', 'in_review', 'reviewed']) {
      const id = await insertAs(env.migratorUrl, w.tenantA, {
        status,
        draft: validatedDraft(year),
      });
      expect(await finalizeAs(w.tenantA, w.ownerA, id), status).toBeNull();
      expect((await numberOf(id)).invoice_number).toBeNull();
    }
    expect(await counter(w.tenantA, year)).toBeNull();
  });

  it('keeps counting past 9999 instead of truncating: RE-2036-10000', async () => {
    const year = 2036;
    const id = await insertAs(env.migratorUrl, w.tenantA, {
      status: 'validated',
      draft: validatedDraft(year),
    });
    await asRole(
      env.migratorUrl,
      'INSERT INTO invoice_counters (tenant_id, year, last_number) VALUES ($1, $2, 9999)',
      [w.tenantA, year],
    );
    expect(await finalizeAs(w.tenantA, w.ownerA, id)).toBe('RE-2036-10000');
  });
});

describe('who may finalize and touch the counter', () => {
  it("cannot finalize another tenant's invoice: nothing happens, B's counter is untouched", async () => {
    const year = 2037;
    const idB = await insertAs(env.migratorUrl, w.tenantB, {
      status: 'validated',
      draft: validatedDraft(year),
    });
    expect(await finalizeAs(w.tenantA, w.ownerA, idB)).toBeNull();
    expect(await numberOf(idB)).toEqual({ invoice_number: null, status: 'validated' });
    expect(await counter(w.tenantB, year)).toBeNull();
  });

  it('an advisor or a stranger may not finalize (42501)', async () => {
    const id = await insertAs(env.migratorUrl, w.tenantA, {
      status: 'validated',
      draft: validatedDraft(2038),
    });
    expect(await sqlState(finalizeAs(w.tenantA, w.advisorA, id))).toBe('42501');
    expect(await sqlState(finalizeAs(w.tenantA, w.stranger, id))).toBe('42501');
    expect((await numberOf(id)).invoice_number).toBeNull();
  });

  it('the app role cannot write invoice_counters directly (42501), but members can read their own', async () => {
    const ctx = { tenantId: w.tenantA, userId: w.ownerA };
    const run = (sql: string) => sqlState(db.withTenant(ctx, (tx) => tx.query(sql)));
    expect(await run('UPDATE invoice_counters SET last_number = 0')).toBe('42501');
    expect(
      await run(
        `INSERT INTO invoice_counters (tenant_id, year, last_number) VALUES ('${w.tenantA}', 2099, 1)`,
      ),
    ).toBe('42501');
    expect(await run('DELETE FROM invoice_counters')).toBe('42501');
    const own = await db.withTenant(ctx, (tx) =>
      tx.query<{ tenant_id: string }>('SELECT tenant_id FROM invoice_counters'),
    );
    expect(own.rows.length).toBeGreaterThan(0);
    expect(own.rows.every((r) => r.tenant_id === w.tenantA)).toBe(true);
  });

  it('the app role cannot write a number itself or finalize by setting the status', async () => {
    const id = await insertAs(env.migratorUrl, w.tenantA, {
      status: 'validated',
      draft: validatedDraft(2039),
    });
    const ctx = { tenantId: w.tenantA, userId: w.ownerA };
    expect(
      await sqlState(
        db.withTenant(ctx, (tx) =>
          tx.query(`UPDATE invoices SET invoice_number = 'RE-2039-0001' WHERE id = $1`, [id]),
        ),
      ),
    ).toBe('42501');
    const direct = await sqlState(
      db.withTenant(ctx, (tx) =>
        tx.query(
          `UPDATE invoices SET status = 'finalized', artifacts_status = 'pending' WHERE id = $1`,
          [id],
        ),
      ),
    );
    expect(direct).not.toBe('no error');
    expect(await numberOf(id)).toEqual({ invoice_number: null, status: 'validated' });
  });

  it('rejects an id that is not a UUID', async () => {
    await expect(finalizeAs(w.tenantA, w.ownerA, 'nope')).rejects.toThrow(/UUID/);
  });
});
