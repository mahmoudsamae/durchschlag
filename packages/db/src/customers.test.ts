import { type Customer } from '@durchschlag/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { readAuditChain, verifyTenantAudit } from './audit.js';
import {
  createCustomer,
  findCustomerMatch,
  getCustomer,
  InvalidCustomerError,
  listCustomers,
  setCustomerArchived,
  updateCustomer,
} from './customers.js';
import { createDb, type Tx } from './db.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

const env = inject('db');
const db = createDb(env.appUrl);
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await db.close();
});

const as = <T>(tenantId: string, userId: string, fn: (tx: Tx) => Promise<T>) =>
  db.withTenant({ tenantId, userId }, fn);
const asA = <T>(fn: (tx: Tx) => Promise<T>) => as(w.tenantA, w.ownerA, fn);

const customer = (change: Partial<Customer> = {}): Customer => ({
  name: 'Müller & Söhne GmbH',
  address: { street: 'Domplatz 1', postalCode: '93047', city: 'Regensburg', country: 'DE' },
  vatId: 'DE987654328',
  email: 'rechnung@mueller.example',
  defaultFormat: 'zugferd',
  paymentDays: 30,
  skonto: [{ days: 14, percent: '2' }],
  ...change,
});

describe('the customer register', () => {
  it('stores, reads back and changes a customer', async () => {
    const id = await asA((tx) => createCustomer(tx, customer()));
    expect(await asA((tx) => getCustomer(tx, id))).toMatchObject({
      name: 'Müller & Söhne GmbH',
      vatId: 'DE987654328',
      buyerReference: null,
      paymentDays: 30,
      skonto: [{ days: 14, percent: '2' }],
      archived: false,
    });
    expect(
      await asA((tx) => updateCustomer(tx, id, customer({ name: 'Müller AG', skonto: [] }))),
    ).toBe(true);
    expect(await asA((tx) => getCustomer(tx, id))).toMatchObject({ name: 'Müller AG', skonto: [] });
  });

  it('refuses an invalid customer before it reaches the database', async () => {
    await expect(asA((tx) => createCustomer(tx, customer({ vatId: 'DE123' })))).rejects.toThrow(
      InvalidCustomerError,
    );
  });

  it('keeps the database rules: a Leitweg-ID forces XRechnung, a reference has a kind, terms have no "#"', async () => {
    const insert = (columns: string, values: string) =>
      sqlState(
        asRole(
          env.migratorUrl,
          `INSERT INTO customers (tenant_id, name, ${columns}) VALUES ($1, 'x', ${values})`,
          [w.tenantA],
        ),
      );
    expect(
      await insert('buyer_reference, reference_kind, email', `'r', 'leitweg', 'a@b.example'`),
    ).toBe('23514');
    expect(await insert('buyer_reference', `'r'`)).toBe('23514');
    expect(await insert('payment_terms', `'#SKONTO#'`)).toBe('23514');
  });

  it('archives and restores, and lists active and archived apart', async () => {
    const id = await asA((tx) =>
      createCustomer(tx, customer({ name: 'Zacher KG', vatId: undefined })),
    );
    const names = async (archived: boolean) =>
      (await asA((tx) => listCustomers(tx, { archived, q: 'zacher' }))).rows.map((r) => r.id);
    expect(await asA((tx) => setCustomerArchived(tx, id, true))).toBe(true);
    expect(await asA((tx) => setCustomerArchived(tx, id, true))).toBe(false);
    expect(await names(false)).toEqual([]);
    expect(await names(true)).toEqual([id]);
    expect(
      await asA((tx) =>
        findCustomerMatch(tx, { name: 'Zacher KG', postalCode: '93047', vatId: '' }),
      ),
    ).toBeNull();
    expect(await asA((tx) => setCustomerArchived(tx, id, false))).toBe(true);
    expect(await names(false)).toEqual([id]);
    expect(
      await asA((tx) =>
        findCustomerMatch(tx, { name: 'zacher kg', postalCode: '93047', vatId: '' }),
      ),
    ).toMatchObject({ id });
  });

  it('walks the list by keyset, in name order, and takes "%" as text', async () => {
    await asA(async (tx) => {
      for (const n of [5, 1, 4, 2, 3]) {
        await createCustomer(tx, customer({ name: `Seite ${String(n)}`, vatId: undefined }));
      }
    });
    const seen: string[] = [];
    let after: string | undefined;
    do {
      const page = await asA((tx) =>
        listCustomers(tx, { q: 'Seite', limit: 2, ...(after ? { after } : {}) }),
      );
      seen.push(...page.rows.map((r) => r.name));
      after = page.next ?? undefined;
    } while (after);
    expect(seen).toEqual(['Seite 1', 'Seite 2', 'Seite 3', 'Seite 4', 'Seite 5']);
    expect((await asA((tx) => listCustomers(tx, { q: '%' }))).rows).toEqual([]);
  });

  it('cannot be deleted while an invoice points at it', async () => {
    await asRole(env.migratorUrl, 'UPDATE invoices SET customer_id = $1 WHERE id = $2', [
      w.customerA,
      w.invoiceA,
    ]);
    expect(
      await sqlState(asA((tx) => tx.query('DELETE FROM customers WHERE id = $1', [w.customerA]))),
    ).toBe('23503');
  });
});

describe('who may do what', () => {
  it('hides another company’s customers and refuses to change them', async () => {
    expect(await asA((tx) => getCustomer(tx, w.customerB))).toBeNull();
    expect(await asA((tx) => updateCustomer(tx, w.customerB, customer()))).toBe(false);
    expect(await asA((tx) => setCustomerArchived(tx, w.customerB, true))).toBe(false);
  });

  it('lets a member write and an advisor only read; an expired advisor sees nothing', async () => {
    const id = await as(w.tenantA, w.memberA, (tx) =>
      createCustomer(tx, customer({ name: 'Vom Mitglied' })),
    );
    expect(await as(w.tenantA, w.advisorA, (tx) => getCustomer(tx, id))).not.toBeNull();
    expect(await as(w.tenantA, w.advisorA, (tx) => updateCustomer(tx, id, customer()))).toBe(false);
    expect(await as(w.tenantA, w.advisorA, (tx) => setCustomerArchived(tx, id, true))).toBe(false);
    expect(await sqlState(as(w.tenantA, w.advisorA, (tx) => createCustomer(tx, customer())))).toBe(
      '42501',
    );
    expect(await as(w.tenantA, w.expiredAdvisorA, (tx) => getCustomer(tx, id))).toBeNull();
  });
});

describe('customer events in the audit chain', () => {
  it('records create, change, archive and restore once each, with field names and no values', async () => {
    const secret = customer({ name: 'Geheimname GmbH', email: 'geheim@kunde.example' });
    const changed = { ...secret, name: 'Anderer Name GmbH', paymentTerms: 'Sofort.', skonto: [] };
    const id = await as(w.tenantA, w.memberA, async (tx) => createCustomer(tx, secret));
    await asA((tx) => updateCustomer(tx, id, changed));
    await asA((tx) => updateCustomer(tx, id, changed)); // nothing changes: no event
    await asA((tx) => setCustomerArchived(tx, id, true));
    await asA((tx) => setCustomerArchived(tx, id, false));

    const events = (await asA(readAuditChain)).filter((e) => e.targetId === id);
    expect(events.map((e) => [e.action, e.targetType, e.actorId, e.payload])).toEqual([
      ['customer.created', 'customer', w.memberA, {}],
      ['customer.updated', 'customer', w.ownerA, { fields: 'name payment skonto' }],
      ['customer.archived', 'customer', w.ownerA, {}],
      ['customer.restored', 'customer', w.ownerA, {}],
    ]);
    const stored = JSON.stringify(events);
    for (const value of ['Geheimname', 'Anderer', 'geheim@', 'DE987654328', 'Domplatz', 'Sofort']) {
      expect(stored).not.toContain(value);
    }
    expect((await asA(verifyTenantAudit)).ok).toBe(true);
  });

  it('records every field name of one large change within the payload limit', async () => {
    const id = await asA((tx) => createCustomer(tx, customer({ name: 'Alles' })));
    await asA((tx) =>
      updateCustomer(tx, id, {
        name: 'Alles anders',
        address: { street: 'Neu 2', postalCode: '10115', city: 'Berlin', country: 'DE' },
        email: 'neu@kunde.example',
        buyerReference: '04011000-1234512345-06',
        referenceKind: 'leitweg',
        defaultFormat: 'xrechnung',
        paymentDays: 7,
        skonto: [],
      }),
    );
    const last = (await asA(readAuditChain)).filter((e) => e.targetId === id).at(-1);
    expect(last?.payload['fields']).toBe(
      'name address vatId email reference format payment skonto',
    );
  });
});
