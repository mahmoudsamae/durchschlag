import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDb, type Tx } from './db.js';
import { asRole, seedWorld, sqlState, READABLE_TABLES, type World } from './test-support/seed.js';

// Roles inside a tenant: owners and members write, advisors read while their access has not expired (T6).
const env = inject('db');
const db = createDb(env.appUrl);
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await db.close();
});

const as = <T>(userId: string, fn: (tx: Tx) => Promise<T>) =>
  db.withTenant({ tenantId: w.tenantA, userId }, fn);

describe('advisor (read-only, time limited)', () => {
  it('reads the customers and invoices of the tenant', async () => {
    await as(w.advisorA, async (tx) => {
      expect((await tx.query('SELECT id FROM customers')).rows).toEqual([{ id: w.customerA }]);
      expect((await tx.query('SELECT id FROM invoices')).rows).toEqual([{ id: w.invoiceA }]);
      expect((await tx.query('SELECT id FROM tenants')).rows).toEqual([{ id: w.tenantA }]);
    });
  });

  it('cannot insert (42501), and updates or deletes affect nothing', async () => {
    expect(
      await sqlState(
        as(w.advisorA, (tx) =>
          tx.query('INSERT INTO customers (tenant_id, name) VALUES ($1, $2)', [w.tenantA, 'X']),
        ),
      ),
    ).toBe('42501');
    await as(w.advisorA, async (tx) => {
      expect(
        (await tx.query(`UPDATE customers SET name = 'geändert' WHERE id = $1`, [w.customerA]))
          .rowCount,
      ).toBe(0);
      expect((await tx.query('DELETE FROM invoices WHERE id = $1', [w.invoiceA])).rowCount).toBe(0);
      expect(
        (await tx.query(`UPDATE tenants SET name = 'geändert' WHERE id = $1`, [w.tenantA]))
          .rowCount,
      ).toBe(0);
    });
  });

  it('an expired advisor reads nothing at all', async () => {
    await as(w.expiredAdvisorA, async (tx) => {
      for (const table of READABLE_TABLES) {
        const r = await tx.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
        expect(Number(r.rows[0]?.n), table).toBe(0);
      }
    });
  });
});

describe('member and owner', () => {
  it('a member can create and change customers and invoices', async () => {
    const id = randomUUID();
    await as(w.memberA, async (tx) => {
      await tx.query('INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, $3)', [
        w.tenantA,
        id,
        'Neukunde',
      ]);
      expect(
        (await tx.query(`UPDATE customers SET name = 'Neukunde AG' WHERE id = $1`, [id])).rowCount,
      ).toBe(1);
      expect((await tx.query('DELETE FROM customers WHERE id = $1', [id])).rowCount).toBe(1);
    });
  });

  it('only an owner manages memberships and renames the tenant', async () => {
    const newcomer = randomUUID();
    expect(
      await sqlState(
        as(w.memberA, (tx) =>
          tx.query(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'member')`, [
            w.tenantA,
            newcomer,
          ]),
        ),
      ),
    ).toBe('42501');
    await as(w.memberA, async (tx) => {
      expect(
        (await tx.query(`UPDATE tenants SET name = 'Umbenannt' WHERE id = $1`, [w.tenantA]))
          .rowCount,
      ).toBe(0);
    });
    await asRole(env.migratorUrl, 'INSERT INTO users (id, email) VALUES ($1, $2)', [
      newcomer,
      `${newcomer}@example.test`,
    ]);
    await as(w.ownerA, async (tx) => {
      await tx.query(
        `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'member')`,
        [w.tenantA, newcomer],
      );
      expect(
        (await tx.query('DELETE FROM memberships WHERE user_id = $1', [newcomer])).rowCount,
      ).toBe(1);
      expect(
        (
          await tx.query(`UPDATE tenants SET name = 'Bäckerei Muster GmbH' WHERE id = $1`, [
            w.tenantA,
          ])
        ).rowCount,
      ).toBe(1);
    });
  });

  it('an owner cannot grant access to another tenant', async () => {
    const state = await sqlState(
      as(w.ownerA, (tx) =>
        tx.query(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`, [
          w.tenantB,
          w.ownerA,
        ]),
      ),
    );
    expect(state).toBe('42501');
  });
});
