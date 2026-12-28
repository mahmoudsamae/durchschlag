import { randomUUID } from 'node:crypto';

import { InvoiceDraftSchema } from '@durchschlag/core';
import pg from 'pg';

import { DEMO_MASTER_DATA } from '../seed-demo.js';

/** A valid review draft (fictitious data), checked against the core contract before it is stored. */
export function sampleDraft(buyerName = 'Café Beispiel GmbH'): Record<string, unknown> {
  const draft = {
    documentType: '380',
    issueDate: '2026-12-14',
    buyer: {
      name: buyerName,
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
  };
  InvoiceDraftSchema.parse(draft);
  return draft;
}

/** Two tenants with members of every kind, one customer and one invoice each. */
export interface World {
  tenantA: string;
  tenantB: string;
  ownerA: string;
  memberA: string;
  advisorA: string;
  expiredAdvisorA: string;
  ownerB: string;
  /** A user that is a member of no tenant. */
  stranger: string;
  customerA: string;
  customerB: string;
  invoiceA: string;
  invoiceB: string;
}

/** Seeds as the migrator, which may bypass RLS. Fresh random ids per call, so test files never collide. */
export async function seedWorld(migratorUrl: string): Promise<World> {
  const w: World = {
    tenantA: randomUUID(),
    tenantB: randomUUID(),
    ownerA: randomUUID(),
    memberA: randomUUID(),
    advisorA: randomUUID(),
    expiredAdvisorA: randomUUID(),
    ownerB: randomUUID(),
    stranger: randomUUID(),
    customerA: randomUUID(),
    customerB: randomUUID(),
    invoiceA: randomUUID(),
    invoiceB: randomUUID(),
  };
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO tenants (id, name) VALUES ($1, $2), ($3, $4)', [
      w.tenantA,
      'Bäckerei Muster GmbH',
      w.tenantB,
      'Konditorei Beispiel GmbH',
    ]);
    await client.query(
      `INSERT INTO users (id, email) SELECT u, u || '@example.test' FROM unnest($1::uuid[]) AS u`,
      [[w.ownerA, w.memberA, w.advisorA, w.expiredAdvisorA, w.ownerB]],
    );
    await client.query(
      `INSERT INTO memberships (tenant_id, user_id, role, advisor_expires_at) VALUES
         ($1, $2, 'owner', NULL), ($1, $3, 'member', NULL),
         ($1, $4, 'advisor', now() + interval '30 days'), ($1, $5, 'advisor', now() - interval '1 day'),
         ($6, $7, 'owner', NULL)`,
      [w.tenantA, w.ownerA, w.memberA, w.advisorA, w.expiredAdvisorA, w.tenantB, w.ownerB],
    );
    // Master data of both tenants: finalizing copies it into the invoice (the seller snapshot).
    await client.query(
      'INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $3), ($2, $3)',
      [w.tenantA, w.tenantB, JSON.stringify(DEMO_MASTER_DATA)],
    );
    await client.query(
      'INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, $3), ($4, $5, $6)',
      [w.tenantA, w.customerA, 'Kunde von A', w.tenantB, w.customerB, 'Kunde von B'],
    );
    await client.query(
      `INSERT INTO invoices (tenant_id, id, document_type, draft) VALUES ($1, $2, '380', $3), ($4, $5, '380', $6)`,
      [
        w.tenantA,
        w.invoiceA,
        sampleDraft('Kunde von A'),
        w.tenantB,
        w.invoiceB,
        sampleDraft('Kunde von B'),
      ],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
  return w;
}

/** Runs one statement as the given role, outside of any tenant context. */
export async function asRole<T extends pg.QueryResultRow>(
  url: string,
  sql: string,
  values: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await client.query<T>(sql, values);
  } finally {
    await client.end();
  }
}

/** The SQLSTATE of a failed statement, or 'no error'. */
export async function sqlState(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'no error';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

export const TABLES = [
  'tenants',
  'memberships',
  'customers',
  'invoices',
  'invoice_counters',
  'invoice_validations',
  'invoice_artifacts',
  'number_range_prefixes',
  'number_range_starts',
  'documents',
  'jobs',
  'templates',
  'extractions',
  // The two other AI tables (ai_budget_day, ai_reservations) have no grant for the runtime roles: see ai.test.ts.
  'ai_calls',
  'ai_budget_month',
  'exports',
  'export_invoices',
  'billing_customers',
  'subscriptions',
  'stripe_events',
  'incoming_invoices',
  'incoming_files',
  'incoming_validations',
  'export_incoming',
  'onboarding_marks',
] as const;
/** The webhook inbox has no SELECT for any runtime role: refused, not empty (billing.test.ts). */
export const READABLE_TABLES = TABLES.filter((t) => t !== 'stripe_events');
