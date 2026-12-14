import { randomUUID } from 'node:crypto';

import { DOCUMENT_TYPE_CODES, INVOICE_STATES, TRANSITIONS } from '@durchschlag/core';
import { beforeAll, describe, expect, inject, it } from 'vitest';

import { frozenColumns } from './test-support/invoices.js';
import { asRole, sampleDraft, seedWorld, sqlState, type World } from './test-support/seed.js';

// The database enums must be exactly the vocabularies of packages/core. Runs as the migrator (owner).
const env = inject('db');
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});

/** Values of an `x IN (...)` CHECK constraint, read back from the catalog. */
async function checkValues(table: string, column: string): Promise<string[]> {
  const r = await asRole<{ def: string }>(
    env.migratorUrl,
    `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
      WHERE c.conrelid = $1::regclass AND c.contype = 'c' AND c.conname = $2`,
    [table, `${table}_${column}_check`],
  );
  expect(r.rowCount, `${table}.${column}`).toBe(1);
  return [...(r.rows[0]?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1] ?? '').sort();
}

const insertInvoice = (columns: Record<string, unknown>) => {
  const all = { tenant_id: w.tenantA, document_type: '380', draft: sampleDraft(), ...columns };
  const names = Object.keys(all);
  return asRole(
    env.migratorUrl,
    `INSERT INTO invoices (${names.join(', ')}) VALUES (${names.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(all),
  );
};

describe('enums match packages/core', () => {
  it('invoices.status allows exactly INVOICE_STATES', async () => {
    expect(await checkValues('invoices', 'status')).toEqual([...INVOICE_STATES].sort());
  });

  it('invoices.document_type allows exactly DOCUMENT_TYPE_CODES', async () => {
    expect(await checkValues('invoices', 'document_type')).toEqual([...DOCUMENT_TYPE_CODES].sort());
  });

  it('invoices.failed_origin allows exactly the states the core state machine fails from', async () => {
    const origins = [
      ...new Set(TRANSITIONS.filter((t) => t.to === 'failed').map((t) => t.from)),
    ].sort();
    expect(await checkValues('invoices', 'failed_origin')).toEqual(origins);
  });

  it('memberships.role allows exactly owner, member, advisor', async () => {
    expect(await checkValues('memberships', 'role')).toEqual(['advisor', 'member', 'owner']);
  });

  it('every state can be stored (with the columns its state requires)', async () => {
    const creditNote = randomUUID();
    await insertInvoice({
      id: creditNote,
      document_type: '381',
      ...frozenColumns('finalized', 'RE-2045-0001'),
    });
    let k = 1;
    for (const status of INVOICE_STATES) {
      const columns: Record<string, unknown> = { id: randomUUID(), status };
      if (status === 'failed') columns['failed_origin'] = 'extracting';
      if (status === 'finalized' || status === 'sent' || status === 'cancelled') {
        Object.assign(
          columns,
          frozenColumns('finalized', `RE-2045-${String(++k).padStart(4, '0')}`),
          { status },
        );
      }
      if (status === 'cancelled') columns['cancelled_by_invoice_id'] = creditNote;
      expect(await sqlState(insertInvoice(columns)), status).toBe('no error');
    }
  });
});

describe('constraints (23514 = check violation)', () => {
  it.each([
    ['an unknown status', { status: 'done' }],
    ['failed without its origin', { status: 'failed' }],
    ['an origin without failed', { status: 'reviewed', failed_origin: 'reviewed' }],
    ['an unknown origin', { status: 'failed', failed_origin: 'uploaded' }],
    ['document type 384', { document_type: '384' }],
    ['an invoice number without a year', { invoice_number: 'RE-2026-0001' }],
    ['a year without an invoice number', { number_year: 2026 }],
    ['only some totals', { line_total: 100 }],
    ['a draft that is a JSON array', { draft: JSON.stringify([1, 2]) }],
  ])('rejects %s', async (_label, columns) => {
    expect(await sqlState(insertInvoice({ id: randomUUID(), ...columns }))).toBe('23514');
  });

  it('accepts all totals together', async () => {
    const totals = {
      line_total: 23500,
      allowance_total: 500,
      charge_total: 0,
      tax_exclusive: 23000,
      tax_total: 2630,
      tax_inclusive: 25630,
      prepaid: 0,
      rounding_amount: 0,
      payable: 25630,
    };
    expect(await sqlState(insertInvoice({ id: randomUUID(), ...totals }))).toBe('no error');
  });

  it.each([
    ['an advisor without expiry', 'advisor', null],
    ['an owner with an expiry', 'owner', new Date(Date.now() + 86_400_000)],
    ['an unknown role', 'admin', null],
  ])('memberships reject %s', async (_label, role, expires) => {
    const state = await sqlState(
      asRole(
        env.migratorUrl,
        'INSERT INTO memberships (tenant_id, user_id, role, advisor_expires_at) VALUES ($1, $2, $3, $4)',
        [w.tenantA, randomUUID(), role, expires],
      ),
    );
    expect(state).toBe('23514');
  });

  it('rejects an empty tenant name', async () => {
    expect(
      await sqlState(asRole(env.migratorUrl, `INSERT INTO tenants (name) VALUES ('   ')`)),
    ).toBe('23514');
  });
});

describe('indexes', () => {
  it('has (tenant_id, status) and (tenant_id, created_at) on invoices', async () => {
    const r = await asRole<{ indexdef: string }>(
      env.migratorUrl,
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'invoices' ORDER BY indexname`,
    );
    const defs = r.rows.map((x) => x.indexdef);
    expect(defs.some((d) => d.includes('(tenant_id, status)'))).toBe(true);
    expect(defs.some((d) => d.includes('(tenant_id, created_at)'))).toBe(true);
  });
});
