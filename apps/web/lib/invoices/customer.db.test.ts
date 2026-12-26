import { randomUUID } from 'node:crypto';

import { buildInvoice, type Customer } from '@durchschlag/core';
import {
  createCorrection,
  createCustomer,
  createDb,
  DEMO_MASTER_DATA,
  getCustomer,
  getInvoice,
  setCustomerArchived,
  type Tx,
  updateCustomer,
} from '@durchschlag/db';
import { generateXml } from '@durchschlag/einvoice';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import type { Member } from '../auth/context';
import { formFromDemo, type ReviewForm } from '../review/model';
import { confirmReviewCommand, finalizeCommand } from './commands';
import { saveBuyerCommand } from './customer-commands';
import { tenantSubject } from './subject';

// The customer register and an invoice (ADR-0020), against a real PostgreSQL: confirming links only an active customer
// of the company, saving a buyer never makes a second one, and a later change of the customer reaches nothing that was
// already confirmed or finalized.

declare module 'vitest' {
  export interface ProvidedContext {
    db: { migratorUrl: string; appUrl: string; workerUrl: string };
  }
}

const env = inject('db');
const db = createDb(env.appUrl, { max: 12 });
const tenantId = randomUUID();
const userId = randomUUID();
const member = { tenantId, userId } as unknown as Member;

async function sql<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  values: unknown[] = [],
) {
  const client = new pg.Client({ connectionString: env.migratorUrl });
  await client.connect();
  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}
const inTenant = <T>(fn: (tx: Tx) => Promise<T>) => db.withTenant({ tenantId, userId }, fn);

const draftOf = (extra: Record<string, unknown> = {}) => ({
  documentType: '380',
  issueDate: '2026-12-01',
  delivery: { date: '2026-11-30' },
  buyerReference: 'K-1042',
  buyer: {
    name: 'Café Beispiel GmbH',
    vatId: 'DE987654328',
    address: { street: 'Beispielweg 2', postalCode: '93049', city: 'Regensburg', country: 'DE' },
  },
  lines: [
    {
      id: '1',
      name: 'Roggenbrot 1 kg',
      quantity: '20',
      unitCode: 'H87',
      unitPrice: '4.50',
      vat: { category: 'S', rate: '7' },
    },
  ],
  ...extra,
});

beforeAll(async () => {
  await sql('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, 'Kunden GmbH']);
  await sql(`INSERT INTO users (id, email) VALUES ($1::uuid, $1::text || '@example.test')`, [
    userId,
  ]);
  await sql(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`, [
    tenantId,
    userId,
  ]);
  await sql('INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2)', [
    tenantId,
    JSON.stringify(DEMO_MASTER_DATA),
  ]);
});
afterAll(() => db.close());

async function inReview(draft: object = draftOf()): Promise<string> {
  const id = randomUUID();
  await sql(
    `INSERT INTO invoices (tenant_id, id, status, document_type, draft) VALUES ($1, $2, 'in_review', '380', $3)`,
    [tenantId, id, JSON.stringify(draft)],
  );
  return id;
}
async function subjectOf(tx: Tx, id: string) {
  const found = await tenantSubject(member, tx, id);
  if (!found) throw new Error('no subject');
  return found.subject;
}
const confirm = (id: string, change: (f: ReviewForm) => ReviewForm = (f) => f) =>
  inTenant(async (tx) => {
    const subject = await subjectOf(tx, id);
    return confirmReviewCommand(tx, subject, change(formFromDemo(subject)));
  });

const customer = (change: Partial<Customer> = {}): Customer => ({
  name: 'Café Beispiel GmbH',
  address: { street: 'Beispielweg 2', postalCode: '93049', city: 'Regensburg', country: 'DE' },
  vatId: 'DE987654328',
  defaultFormat: 'zugferd',
  skonto: [],
  ...change,
});
const linkOf = async (id: string) => (await inTenant((tx) => getInvoice(tx, id)))?.customerId;

describe('the link to the register', () => {
  let known: string;
  beforeAll(async () => {
    known = await inTenant((tx) => createCustomer(tx, customer()));
  });

  it('suggests the matching customer and links nothing by itself', async () => {
    const id = await inReview();
    const subject = await inTenant((tx) => subjectOf(tx, id));
    expect(subject.tenant?.suggestion?.id).toBe(known);
    expect(subject.tenant?.customerId).toBeUndefined();
    expect(formFromDemo(subject).customerId).toBe('');
    expect((await confirm(id)).status).toBe('confirmed');
    expect(await linkOf(id)).toBeNull();
  });

  it('stores the chosen customer with the confirmation', async () => {
    const id = await inReview();
    expect((await confirm(id, (f) => ({ ...f, customerId: known }))).status).toBe('confirmed');
    expect(await linkOf(id)).toBe(known);
  });

  it('refuses another company’s customer, an archived one and nonsense', async () => {
    const id = await inReview();
    const other = randomUUID();
    const foreign = randomUUID();
    await sql('INSERT INTO tenants (id, name) VALUES ($1, $2)', [other, 'Fremd GmbH']);
    await sql('INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, $3)', [
      other,
      foreign,
      'Fremder Kunde',
    ]);
    const archived = await inTenant(async (tx) => {
      const made = await createCustomer(tx, customer({ name: 'Weg GmbH', vatId: undefined }));
      await setCustomerArchived(tx, made, true);
      return made;
    });
    for (const customerId of [foreign, archived, 'x', randomUUID()]) {
      expect((await confirm(id, (f) => ({ ...f, customerId }))).status, customerId).toBe('invalid');
    }
    expect((await inTenant((tx) => getInvoice(tx, id)))?.status).toBe('in_review');
  });

  it('freezes the buyer as used: editing and archiving the customer changes no finalized invoice', async () => {
    const id = await inReview();
    await confirm(id, (f) => ({ ...f, customerId: known }));
    await sql(`UPDATE invoices SET status = 'validated' WHERE id = $1`, [id]);
    await sql(
      `INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, master_updated_at)
       SELECT $1, $2, 1, 'passed', updated_at FROM tenant_master_data WHERE tenant_id = $1`,
      [tenantId, id],
    );
    expect((await inTenant((tx) => finalizeCommand(tx, id))).status).toBe('finalized');
    const xml = async () => {
      const invoice = await inTenant((tx) => getInvoice(tx, id));
      if (!invoice?.draft) throw new Error('no draft');
      const made = await generateXml(
        { ...buildInvoice(invoice.draft, DEMO_MASTER_DATA), number: invoice.invoiceNumber ?? '' },
        'zugferd',
      );
      if (!made.ok) throw new Error('no xml');
      return { draft: invoice.draft, xml: made.value, customerId: invoice.customerId };
    };
    const before = await xml();

    await inTenant(async (tx) => {
      await updateCustomer(
        tx,
        known,
        customer({
          name: 'Ganz neuer Name AG',
          address: { street: 'Anderswo 9', postalCode: '10115', city: 'Berlin', country: 'DE' },
        }),
      );
      await setCustomerArchived(tx, known, true);
    });
    expect(await xml()).toEqual(before);
    expect(before.xml).toContain('Café Beispiel GmbH');
    expect(before.xml).not.toContain('Ganz neuer Name');
    await expect(
      inTenant((tx) => tx.query('UPDATE invoices SET customer_id = NULL WHERE id = $1', [id])),
    ).rejects.toMatchObject({ code: '55000' });
  });
});

describe('"Als Kunde speichern"', () => {
  const formFor = async (change: (f: ReviewForm) => ReviewForm) => {
    const id = await inReview();
    return change(formFromDemo(await inTenant((tx) => subjectOf(tx, id))));
  };
  const save = (form: unknown) => inTenant((tx) => saveBuyerCommand(tx, form));

  it('creates the customer once, then offers the one that exists', async () => {
    const form = await formFor((f) => ({
      ...f,
      buyerReference: '04011000-1234512345-06',
      buyer: { ...f.buyer, name: 'Amt Neustadt', vatId: '', email: 'amt@neustadt.example' },
    }));
    const first = await save(form);
    expect(first.status).toBe('created');
    const second = await save(form);
    expect(second.status).toBe('exists');
    if (first.status !== 'created' || second.status !== 'exists') return;
    expect(second.customer.id).toBe(first.customer.id);
    expect(await inTenant((tx) => getCustomer(tx, first.customer.id))).toMatchObject({
      referenceKind: 'leitweg',
      defaultFormat: 'xrechnung',
    });
  });

  it('names the field that does not pass and creates nothing', async () => {
    const form = await formFor((f) => ({
      ...f,
      buyer: { ...f.buyer, name: 'Falsche Nummer KG', vatId: 'DE123' },
    }));
    expect(await save(form)).toEqual({ status: 'invalid', paths: ['vatId'] });
    expect(await save({ nonsense: true })).toEqual({ status: 'invalid', paths: [] });
    const made = await sql<{ n: string }>(
      `SELECT count(*) AS n FROM customers WHERE tenant_id = $1 AND name = 'Falsche Nummer KG'`,
      [tenantId],
    );
    expect(made.rows[0]?.n).toBe('0');
  });
});

describe('Skonto from the review to the correction', () => {
  const withTerms = (f: ReviewForm): ReviewForm => ({
    ...f,
    dueDate: '2026-12-31',
    paymentTerms: 'Sonst netto bis zum 31.12.2026.',
    skonto: [
      { days: '14', percent: '2' },
      { days: '', percent: '' },
    ],
  });

  it('is stored, comes back when the review is opened again, is finalized and is not copied to the 381', async () => {
    const id = await inReview();
    expect((await confirm(id, withTerms)).status).toBe('confirmed');
    await sql(`UPDATE invoices SET status = 'validation_failed' WHERE id = $1`, [id]);
    await sql(`UPDATE invoices SET status = 'in_review' WHERE id = $1`, [id]);
    const reopened = formFromDemo(await inTenant((tx) => subjectOf(tx, id)));
    expect(reopened.paymentTerms).toBe('Sonst netto bis zum 31.12.2026.');
    expect(reopened.skonto[0]).toEqual({ days: '14', percent: '2' });

    expect((await confirm(id)).status).toBe('confirmed');
    await sql(`UPDATE invoices SET status = 'validated' WHERE id = $1`, [id]);
    await sql(
      `INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, master_updated_at)
       SELECT $1, $2, i.review_round, 'passed', m.updated_at FROM invoices i
         JOIN tenant_master_data m ON m.tenant_id = i.tenant_id WHERE i.tenant_id = $1 AND i.id = $2`,
      [tenantId, id],
    );
    expect((await inTenant((tx) => finalizeCommand(tx, id))).status).toBe('finalized');
    const invoice = await inTenant((tx) => getInvoice(tx, id));
    expect(invoice?.draft?.skonto).toEqual([{ days: 14, percent: '2' }]);
    expect(invoice?.totals?.payable).toBe(9630);

    const correction = await inTenant((tx) => createCorrection(tx, id, 'Falscher Betrag'));
    const draft = (await inTenant((tx) => getInvoice(tx, correction)))?.draft;
    expect(draft?.documentType).toBe('381');
    expect(draft).not.toHaveProperty('skonto');
    expect(draft).not.toHaveProperty('paymentTerms');
  });
});
