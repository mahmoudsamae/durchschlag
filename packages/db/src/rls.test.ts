import { randomUUID } from 'node:crypto';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDb, type Tx } from './db.js';
import { asRole, seedWorld, sqlState, READABLE_TABLES, type World } from './test-support/seed.js';

// Tenant isolation through Row Level Security, as the runtime role durchschlag_app (docs/security.md, T2).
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
const count = async (tx: Tx, table: string) =>
  Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n);

describe('tenant A sees only tenant A', () => {
  it('reads exactly its own rows in every table', async () => {
    await asOwnerA(async (tx) => {
      expect((await tx.query('SELECT id FROM tenants')).rows).toEqual([{ id: w.tenantA }]);
      const memberships = await tx.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM memberships',
      );
      expect(memberships.rows.length).toBe(4);
      expect(memberships.rows.every((r) => r.tenant_id === w.tenantA)).toBe(true);
      expect((await tx.query('SELECT id FROM customers')).rows).toEqual([{ id: w.customerA }]);
      expect((await tx.query('SELECT id FROM invoices')).rows).toEqual([{ id: w.invoiceA }]);
    });
  });

  it('cannot read a row of tenant B, even by its id', async () => {
    await asOwnerA(async (tx) => {
      expect((await tx.query('SELECT * FROM invoices WHERE id = $1', [w.invoiceB])).rowCount).toBe(
        0,
      );
      expect(
        (await tx.query('SELECT * FROM customers WHERE id = $1', [w.customerB])).rowCount,
      ).toBe(0);
      expect((await tx.query('SELECT * FROM tenants WHERE id = $1', [w.tenantB])).rowCount).toBe(0);
      expect(
        (await tx.query('SELECT * FROM memberships WHERE tenant_id = $1', [w.tenantB])).rowCount,
      ).toBe(0);
    });
  });

  it('cannot update or delete a row of tenant B: nothing is affected and B is unchanged', async () => {
    await asOwnerA(async (tx) => {
      expect(
        (await tx.query(`UPDATE customers SET name = 'gekapert' WHERE id = $1`, [w.customerB]))
          .rowCount,
      ).toBe(0);
      expect(
        (await tx.query(`UPDATE invoices SET status = 'extracting' WHERE id = $1`, [w.invoiceB]))
          .rowCount,
      ).toBe(0);
      expect((await tx.query('DELETE FROM invoices WHERE id = $1', [w.invoiceB])).rowCount).toBe(0);
      expect((await tx.query('DELETE FROM customers WHERE id = $1', [w.customerB])).rowCount).toBe(
        0,
      );
      expect(
        (await tx.query('DELETE FROM memberships WHERE tenant_id = $1', [w.tenantB])).rowCount,
      ).toBe(0);
    });
    const b = await asRole<{ name: string }>(
      env.migratorUrl,
      'SELECT name FROM customers WHERE id = $1',
      [w.customerB],
    );
    expect(b.rows).toEqual([{ name: 'Kunde von B' }]);
    const inv = await asRole<{ status: string }>(
      env.migratorUrl,
      'SELECT status FROM invoices WHERE id = $1',
      [w.invoiceB],
    );
    expect(inv.rows).toEqual([{ status: 'uploaded' }]);
  });

  it("cannot insert a row with tenant B's id (42501, row-level security)", async () => {
    const state = await sqlState(
      asOwnerA((tx) =>
        tx.query('INSERT INTO customers (tenant_id, name) VALUES ($1, $2)', [w.tenantB, 'Fremd']),
      ),
    );
    expect(state).toBe('42501');
    const invoice = await sqlState(
      asOwnerA((tx) =>
        tx.query(
          `INSERT INTO invoices (tenant_id, document_type, draft) VALUES ($1, '380', '{}')`,
          [w.tenantB],
        ),
      ),
    );
    expect(invoice).toBe('42501');
  });

  it('cannot move its own row to tenant B', async () => {
    const state = await sqlState(
      asOwnerA((tx) =>
        tx.query('UPDATE customers SET tenant_id = $1 WHERE id = $2', [w.tenantB, w.customerA]),
      ),
    );
    expect(state).toBe('42501');
  });
});

describe('context is checked against membership', () => {
  it("the owner of B with A's tenant id sees nothing (tenant context alone is not enough)", async () => {
    await db.withTenant({ tenantId: w.tenantA, userId: w.ownerB }, async (tx) => {
      for (const table of READABLE_TABLES) expect(await count(tx, table), table).toBe(0);
    });
  });

  it('a user that is a member of no tenant sees nothing', async () => {
    await db.withTenant({ tenantId: w.tenantA, userId: w.stranger }, async (tx) => {
      for (const table of READABLE_TABLES) expect(await count(tx, table), table).toBe(0);
    });
  });
});

describe('no context = zero rows (fail closed)', () => {
  it('every table is empty for the app role without tenant context', async () => {
    for (const table of READABLE_TABLES) {
      const r = await asRole<{ n: string }>(env.appUrl, `SELECT count(*) AS n FROM ${table}`);
      expect(Number(r.rows[0]?.n), table).toBe(0);
    }
  });

  it('a pooled connection that had a context before sees nothing afterwards (setting is "" not NULL)', async () => {
    const client = new pg.Client({ connectionString: env.appUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
        [w.tenantA, w.ownerA],
      );
      expect((await client.query('SELECT id FROM invoices')).rowCount).toBe(1);
      await client.query('COMMIT');
      const leftover = await client.query<{ v: string | null }>(
        "SELECT current_setting('app.tenant_id', true) AS v",
      );
      expect(leftover.rows[0]?.v).toBe('');
      for (const table of READABLE_TABLES) {
        const r = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
        expect(Number(r.rows[0]?.n), table).toBe(0);
      }
    } finally {
      await client.end();
    }
  });
});

describe('withTenant', () => {
  it('rejects ids that are not UUIDs before touching the database', async () => {
    await expect(
      db.withTenant({ tenantId: "x' OR '1'='1", userId: w.ownerA }, () => Promise.resolve(1)),
    ).rejects.toThrow(/UUID/);
    await expect(
      db.withTenant({ tenantId: w.tenantA, userId: '' }, () => Promise.resolve(1)),
    ).rejects.toThrow(/UUID/);
  });

  it('returns the value of the callback and commits', async () => {
    const id = randomUUID();
    const result = await asOwnerA(async (tx) => {
      await tx.query('INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, $3)', [
        w.tenantA,
        id,
        'Neu',
      ]);
      return 'done';
    });
    expect(result).toBe('done');
    expect(
      (await asRole(env.migratorUrl, 'SELECT 1 FROM customers WHERE id = $1', [id])).rowCount,
    ).toBe(1);
  });

  it('rolls back everything when the callback throws', async () => {
    const id = randomUUID();
    await expect(
      asOwnerA(async (tx) => {
        await tx.query('INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, $3)', [
          w.tenantA,
          id,
          'Weg',
        ]);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(
      (await asRole(env.migratorUrl, 'SELECT 1 FROM customers WHERE id = $1', [id])).rowCount,
    ).toBe(0);
  });

  it('refuses to be used after the transaction ended', async () => {
    let leaked: Tx | undefined;
    await asOwnerA((tx) => {
      leaked = tx;
      return Promise.resolve();
    });
    if (leaked === undefined) throw new Error('callback did not run');
    await expect(leaked.query('SELECT 1')).rejects.toThrow(/transaction has ended/);
  });
});
