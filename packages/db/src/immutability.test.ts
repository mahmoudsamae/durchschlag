import { TRANSITIONS } from '@durchschlag/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDb } from './db.js';
import { frozenColumns, insertAs } from './test-support/invoices.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

// Finalized invoices are legal documents: their content can never change and they can never be deleted
// (docs/security.md, T4). Status changes follow the core state machine, enforced in the database.
const env = inject('db');
const db = createDb(env.appUrl);
let w: World;
let n = 0;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await db.close();
});

/** A unique number per test row, so the UNIQUE (tenant_id, invoice_number) constraint never interferes. */
const nextNumber = () => `RE-2040-${String(++n).padStart(4, '0')}`;
const asOwnerA = (sql: string, values: unknown[] = []) =>
  sqlState(db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, (tx) => tx.query(sql, values)));
const asMigrator = (sql: string, values: unknown[] = []) =>
  sqlState(asRole(env.migratorUrl, sql, values));

async function finalized(
  status: 'finalized' | 'sent' = 'finalized',
  documentType = '380',
): Promise<string> {
  return insertAs(env.migratorUrl, w.tenantA, {
    ...frozenColumns(status, nextNumber()),
    document_type: documentType,
  });
}

describe('a finalized invoice is frozen (55000), for the app role AND for the owner of the table', () => {
  it.each([
    ['the draft', `UPDATE invoices SET draft = '{"documentType":"380"}' WHERE id = $1`],
    [
      'a total',
      'UPDATE invoices SET line_total = 1, allowance_total = 0, charge_total = 0, tax_exclusive = 1, tax_total = 0, tax_inclusive = 1, prepaid = 0, rounding_amount = 0, payable = 1 WHERE id = $1',
    ],
    ['the document type', `UPDATE invoices SET document_type = '381' WHERE id = $1`],
    [
      'the customer',
      'UPDATE invoices SET customer_id = (SELECT c.id FROM customers c WHERE c.tenant_id = invoices.tenant_id LIMIT 1) WHERE id = $1',
    ],
  ])('refuses to change %s', async (_label, sql) => {
    const id = await finalized();
    expect(await asOwnerA(sql, [id])).toBe('55000');
    expect(await asMigrator(sql, [id])).toBe('55000');
  });

  it('refuses to change the invoice number or its year, even for the owner of the table', async () => {
    const id = await finalized();
    expect(
      await asMigrator(`UPDATE invoices SET invoice_number = 'RE-2040-9999' WHERE id = $1`, [id]),
    ).toBe('55000');
    expect(await asMigrator('UPDATE invoices SET number_year = 2041 WHERE id = $1', [id])).toBe(
      '55000',
    );
    // the app role is not even allowed to write those columns
    expect(
      await asOwnerA(`UPDATE invoices SET invoice_number = 'RE-2040-9999' WHERE id = $1`, [id]),
    ).toBe('42501');
  });

  it('can never be deleted, by the app role or by the owner of the table', async () => {
    const id = await finalized('sent');
    expect(await asOwnerA('DELETE FROM invoices WHERE id = $1', [id])).toBe('55000');
    expect(await asMigrator('DELETE FROM invoices WHERE id = $1', [id])).toBe('55000');
    expect(
      (await asRole(env.migratorUrl, 'SELECT 1 FROM invoices WHERE id = $1', [id])).rowCount,
    ).toBe(1);
  });

  it('a draft (not finalized) can still be edited and deleted', async () => {
    const id = await insertAs(env.migratorUrl, w.tenantA, { status: 'in_review' });
    expect(await asOwnerA('UPDATE invoices SET line_total = NULL WHERE id = $1', [id])).toBe(
      'no error',
    );
    expect(await asOwnerA('DELETE FROM invoices WHERE id = $1', [id])).toBe('no error');
  });
});

describe('allowed changes after finalization', () => {
  it('finalized -> sent, and the artifacts status may change', async () => {
    const id = await finalized();
    // `ready` needs both files (migration 0011); `failed` is allowed and can be retried.
    expect(
      await asOwnerA(`UPDATE invoices SET artifacts_status = 'failed' WHERE id = $1`, [id]),
    ).toBe('no error');
    expect(await asOwnerA(`UPDATE invoices SET status = 'sent' WHERE id = $1`, [id])).toBe(
      'no error',
    );
  });

  it('sent -> cancelled with a reference to a finalized cancellation document (381) of the same tenant', async () => {
    const original = await finalized('sent');
    const creditNote = await finalized('finalized', '381');
    expect(
      await asOwnerA(
        `UPDATE invoices SET status = 'cancelled', cancelled_by_invoice_id = $2 WHERE id = $1`,
        [original, creditNote],
      ),
    ).toBe('no error');
  });

  it.each([
    ['without a reference', null],
    ['with a reference to an ordinary invoice (380)', '380'],
    ['with a reference to a cancellation document that is not finalized', 'draft-381'],
  ])('refuses to cancel %s', async (_label, kind) => {
    const original = await finalized();
    let reference: string | null = null;
    if (kind === '380') reference = await finalized('finalized', '380');
    if (kind === 'draft-381')
      reference = await insertAs(env.migratorUrl, w.tenantA, { document_type: '381' });
    const state = await asOwnerA(
      `UPDATE invoices SET status = 'cancelled', cancelled_by_invoice_id = $2 WHERE id = $1`,
      [original, reference],
    );
    expect(state).not.toBe('no error');
  });

  it('cannot cancel with a cancellation document of another tenant (the guard refuses before the tenant-scoped foreign key)', async () => {
    const original = await finalized();
    const foreign = await insertAs(env.migratorUrl, w.tenantB, {
      ...frozenColumns('finalized', `RE-2040-B${String(++n)}`),
      document_type: '381',
    });
    const state = await asMigrator(
      `UPDATE invoices SET status = 'cancelled', cancelled_by_invoice_id = $2 WHERE id = $1`,
      [original, foreign],
    );
    expect(state).toBe('55000');
  });
});

describe('status changes follow the core state machine, in every state', () => {
  it('the database transition table equals TRANSITIONS of packages/core', async () => {
    const r = await asRole<{ from_status: string; to_status: string }>(
      env.migratorUrl,
      'SELECT from_status, to_status FROM app.allowed_transitions() ORDER BY 1, 2',
    );
    const db = r.rows.map((x) => `${x.from_status}->${x.to_status}`).sort();
    const core = [...new Set(TRANSITIONS.map((t) => `${t.from}->${t.to}`))].sort();
    expect(db).toEqual(core);
  });

  it.each([
    ['finalized', 'in_review'],
    ['finalized', 'validated'],
    ['sent', 'finalized'],
    ['uploaded', 'validated'],
    ['in_review', 'finalized'],
    ['validated', 'sent'],
  ])('refuses %s -> %s', async (from, to) => {
    const columns =
      from === 'finalized' || from === 'sent'
        ? frozenColumns(from, nextNumber())
        : { status: from };
    const id = await insertAs(env.migratorUrl, w.tenantA, columns);
    expect(await asMigrator('UPDATE invoices SET status = $2 WHERE id = $1', [id, to])).toBe(
      '55000',
    );
  });

  it('a cancelled invoice is terminal', async () => {
    const creditNote = await finalized('finalized', '381');
    const id = await insertAs(env.migratorUrl, w.tenantA, {
      ...frozenColumns('finalized', nextNumber()),
      status: 'cancelled',
      cancelled_by_invoice_id: creditNote,
    });
    for (const to of ['sent', 'finalized', 'uploaded']) {
      expect(await asMigrator('UPDATE invoices SET status = $2 WHERE id = $1', [id, to]), to).toBe(
        '55000',
      );
    }
  });

  it('failed remembers its origin, and a retry may only go back there (closes the gap noted in ADR-0007)', async () => {
    const fromExtraction = await insertAs(env.migratorUrl, w.tenantA, { status: 'extracting' });
    expect(
      await asOwnerA(
        `UPDATE invoices SET status = 'failed', failed_origin = 'reviewed' WHERE id = $1`,
        [fromExtraction],
      ),
    ).toBe('55000');
    expect(
      await asOwnerA(
        `UPDATE invoices SET status = 'failed', failed_origin = 'extracting' WHERE id = $1`,
        [fromExtraction],
      ),
    ).toBe('no error');
    expect(
      await asOwnerA(
        `UPDATE invoices SET status = 'reviewed', failed_origin = NULL WHERE id = $1`,
        [fromExtraction],
      ),
    ).toBe('55000');
    expect(
      await asOwnerA(
        `UPDATE invoices SET status = 'extracting', failed_origin = NULL WHERE id = $1`,
        [fromExtraction],
      ),
    ).toBe('no error');
  });
});

describe('updated_at is maintained on every table', () => {
  it.each([
    ['tenants', 'UPDATE tenants SET name = name WHERE id = $1', 'id'],
    ['memberships', 'UPDATE memberships SET role = role WHERE tenant_id = $1', 'tenant_id'],
    ['customers', 'UPDATE customers SET name = name WHERE tenant_id = $1', 'tenant_id'],
    ['invoices', 'UPDATE invoices SET draft = draft WHERE tenant_id = $1 AND id = $2', 'id'],
    [
      'invoice_counters',
      'UPDATE invoice_counters SET last_number = last_number WHERE tenant_id = $1 AND year = 2050',
      'tenant_id',
    ],
  ])('%s: an update moves updated_at forward', async (table, sql, key) => {
    if (table === 'invoice_counters') {
      await asRole(
        env.migratorUrl,
        "INSERT INTO invoice_counters (tenant_id, kind, year, last_number) VALUES ($1, '380', 2050, 1)",
        [w.tenantA],
      );
    }
    const target = key === 'id' && table === 'invoices' ? w.invoiceA : w.tenantA;
    const read = async () =>
      (
        await asRole<{ t: Date }>(
          env.migratorUrl,
          `SELECT max(updated_at) AS t FROM ${table} WHERE ${key} = $1`,
          [target],
        )
      ).rows[0]?.t;
    const before = await read();
    await asRole(
      env.migratorUrl,
      sql,
      table === 'invoices' ? [w.tenantA, w.invoiceA] : [w.tenantA],
    );
    const after = await read();
    expect(before).toBeInstanceOf(Date);
    expect(after?.getTime()).toBeGreaterThan(before?.getTime() ?? Infinity);
  });
});
