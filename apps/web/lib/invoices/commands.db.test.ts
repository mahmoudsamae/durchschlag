import { randomUUID } from 'node:crypto';

import { createDb, DEMO_MASTER_DATA, getInvoice, type Tx } from '@durchschlag/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import type { Member } from '../auth/context';
import { formFromDemo } from '../review/model';
import {
  confirmReviewCommand,
  finalizeCommand,
  retryArtifactsCommand,
  retryValidationCommand,
} from './commands';
import { tenantSubject } from './subject';

// What a person can do with an invoice of a real company (ADR-0017), against a real PostgreSQL: confirm a review,
// finalize with a double click and in parallel, retry. The server actions only add the session and the role.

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
  await sql('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, 'Befehle GmbH']);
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
const jobsOf = async (type: string, id: string) =>
  Number(
    (
      await sql<{ n: string }>(
        `SELECT count(*) AS n FROM jobs WHERE tenant_id = $1 AND type = $2 AND payload ->> 'invoiceId' = $3`,
        [tenantId, type, id],
      )
    ).rows[0]?.n,
  );

describe('confirming a review', () => {
  it('stores the draft, moves to reviewed, stamps who and when, and queues one validation', async () => {
    const id = await inReview();
    const result = await inTenant(async (tx) => {
      const found = await tenantSubject(member, tx, id);
      if (!found) throw new Error('no subject');
      const first = await confirmReviewCommand(tx, found.subject, formFromDemo(found.subject));
      return first;
    });
    expect(result).toEqual({ status: 'confirmed', round: 1 });
    const invoice = await inTenant((tx) => getInvoice(tx, id));
    expect(invoice).toMatchObject({ status: 'reviewed', reviewedBy: userId, reviewRound: 1 });
    expect(invoice?.totals?.payable).toBe(9630); // 20 x 4,50 + 7 %
    expect(await jobsOf('validate', id)).toBe(1);
  });

  it('a second confirm (double click) changes nothing and queues nothing', async () => {
    const id = await inReview();
    const confirm = () =>
      inTenant(async (tx) => {
        const found = await tenantSubject(member, tx, id);
        // Once reviewed, the invoice has no review subject any more: nothing to confirm.
        return found
          ? confirmReviewCommand(tx, found.subject, formFromDemo(found.subject))
          : { status: 'not_in_review' as const };
      });
    expect((await confirm()).status).toBe('confirmed');
    expect((await confirm()).status).toBe('not_in_review');
    expect(await jobsOf('validate', id)).toBe(1);
  });

  it('refuses a form that does not make an invoice, and a date in the future or a missing service date', async () => {
    const id = await inReview();
    const run = (change: (f: ReturnType<typeof formFromDemo>) => unknown) =>
      inTenant(async (tx) => {
        const found = await tenantSubject(member, tx, id);
        if (!found) throw new Error('no subject');
        return confirmReviewCommand(tx, found.subject, change(formFromDemo(found.subject)));
      });
    expect((await run(() => ({ nonsense: true }))).status).toBe('invalid');
    const future = await run((f) => ({ ...f, issueDate: '2999-01-01' }));
    expect(future).toMatchObject({ status: 'rejected' });
    expect(future.status === 'rejected' && future.findings.map((x) => x.ruleId)).toContain(
      'DS-DATE-FUTURE',
    );
    const noService = await run((f) => ({ ...f, deliveryDate: '' }));
    expect(noService.status === 'rejected' && noService.findings.map((x) => x.ruleId)).toContain(
      'DS-SERVICE-DATE',
    );
    expect((await inTenant((tx) => getInvoice(tx, id)))?.status).toBe('in_review');
    expect(await jobsOf('validate', id)).toBe(0);
  });

  it('a retry after services were down is a new job, once per click', async () => {
    const id = await inReview();
    await sql(`UPDATE invoices SET status = 'reviewed', review_round = 1 WHERE id = $1`, [id]);
    await sql(`UPDATE invoices SET status = 'failed', failed_origin = 'reviewed' WHERE id = $1`, [
      id,
    ]);
    expect(await inTenant((tx) => retryValidationCommand(tx, id))).toBe(true);
    expect(await inTenant((tx) => retryValidationCommand(tx, id))).toBe(false); // not failed any more
    expect(await jobsOf('validate', id)).toBe(1);
  });
});

/** A validated invoice: the validation job's passed verdict is on file. */
async function validated(draft: object = draftOf()): Promise<string> {
  const id = await inReview(draft);
  await sql(`UPDATE invoices SET status = 'reviewed', review_round = 1 WHERE id = $1`, [id]);
  await sql(`UPDATE invoices SET status = 'validated' WHERE id = $1`, [id]);
  await sql(
    `INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, master_updated_at)
     SELECT $1, $2, 1, 'passed', updated_at FROM tenant_master_data WHERE tenant_id = $1`,
    [tenantId, id],
  );
  return id;
}

describe('finalizing', () => {
  it('takes the number and queues the render job in the same transaction; a double click gives the same number', async () => {
    const id = await validated();
    const first = await inTenant((tx) => finalizeCommand(tx, id));
    expect(first).toMatchObject({ status: 'finalized' });
    const number = first.status === 'finalized' ? first.number : '';
    expect(number).toMatch(/^RE-2026-\d{4}$/);
    const again = await inTenant((tx) => finalizeCommand(tx, id));
    expect(again).toEqual({ status: 'already', number });
    expect(await jobsOf('render_artifacts', id)).toBe(1);
    expect((await inTenant((tx) => getInvoice(tx, id)))?.artifactsStatus).toBe('pending');
  });

  it('ten parallel clicks: one number, one job', async () => {
    const id = await validated();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => inTenant((tx) => finalizeCommand(tx, id))),
    );
    expect(results.filter((r) => r.status === 'finalized')).toHaveLength(1);
    expect(new Set(results.map((r) => ('number' in r ? r.number : ''))).size).toBe(1);
    expect(await jobsOf('render_artifacts', id)).toBe(1);
  });

  it('a refusal takes no number and queues nothing', async () => {
    const id = await validated(draftOf({ issueDate: '2999-05-05' }));
    expect(await inTenant((tx) => finalizeCommand(tx, id))).toEqual({
      status: 'refused',
      code: 'future_date',
    });
    expect(await jobsOf('render_artifacts', id)).toBe(0);
    expect((await inTenant((tx) => getInvoice(tx, id)))?.status).toBe('validated');
  });

  it('an invoice that is not validated is not finalized', async () => {
    const id = await inReview();
    expect(await inTenant((tx) => finalizeCommand(tx, id))).toEqual({ status: 'not_validated' });
  });

  it('"Erneut erzeugen" runs again only from failed, once per click, and never touches the number', async () => {
    const id = await validated();
    const done = await inTenant((tx) => finalizeCommand(tx, id));
    const number = done.status === 'finalized' ? done.number : '';
    expect(await inTenant((tx) => retryArtifactsCommand(tx, id))).toBe(false); // still pending
    await sql(`UPDATE invoices SET artifacts_status = 'failed' WHERE id = $1`, [id]);
    expect(await inTenant((tx) => retryArtifactsCommand(tx, id))).toBe(true);
    expect(await inTenant((tx) => retryArtifactsCommand(tx, id))).toBe(false);
    expect(await jobsOf('render_artifacts', id)).toBe(2);
    expect((await inTenant((tx) => getInvoice(tx, id)))?.invoiceNumber).toBe(number);
  });
});

describe('the target format', () => {
  const withBuyer = (email: string | undefined, reference: string) =>
    draftOf({
      buyerReference: reference,
      buyer: {
        name: 'Café Beispiel GmbH',
        vatId: 'DE987654328',
        ...(email === undefined ? {} : { email }),
        address: {
          street: 'Beispielweg 2',
          postalCode: '93049',
          city: 'Regensburg',
          country: 'DE',
        },
      },
    });

  async function confirm(draft: object, requested: boolean): Promise<boolean> {
    const id = await inReview(draft);
    await inTenant(async (tx) => {
      const found = await tenantSubject(member, tx, id);
      if (!found) throw new Error('no subject');
      const result = await confirmReviewCommand(tx, found.subject, {
        ...formFromDemo(found.subject),
        xrechnung: requested,
      });
      expect(result.status).toBe('confirmed');
    });
    return (await inTenant((tx) => getInvoice(tx, id)))?.withXrechnung ?? false;
  }

  it('ZUGFeRD only unless XRechnung was chosen', async () => {
    expect(await confirm(withBuyer('einkauf@cafe.example', 'K-1042'), false)).toBe(false);
  });

  it('XRechnung too when it was chosen and the buyer has an email and a reference', async () => {
    expect(await confirm(withBuyer('einkauf@cafe.example', 'K-1042'), true)).toBe(true);
  });

  it('a choice without the email is ignored: the offer does not exist', async () => {
    expect(await confirm(withBuyer(undefined, 'K-1042'), true)).toBe(false);
  });

  it('a Leitweg-ID makes it required, whatever was chosen', async () => {
    expect(await confirm(withBuyer('einkauf@amt.example', '04011000-1234512345-06'), false)).toBe(
      true,
    );
  });
});
