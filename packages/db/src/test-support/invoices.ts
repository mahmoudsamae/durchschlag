import { randomUUID } from 'node:crypto';

import { DEMO_MASTER_DATA } from '../seed-demo.js';
import { asRole, sampleDraft } from './seed.js';

/** Inserts an invoice directly as the migrator (inserts are not guarded), in any state. Returns its id. */
export async function insertAs(
  migratorUrl: string,
  tenantId: string,
  columns: Record<string, unknown> = {},
): Promise<string> {
  const id = (columns['id'] as string | undefined) ?? randomUUID();
  const all: Record<string, unknown> = {
    tenant_id: tenantId,
    id,
    document_type: '380',
    draft: sampleDraft(),
    ...columns,
  };
  // A validated invoice has been confirmed in review at least once.
  if (all['status'] === 'validated') all['review_round'] ??= 1;
  const names = Object.keys(all);
  await asRole(
    migratorUrl,
    `INSERT INTO invoices (${names.join(', ')}) VALUES (${names.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(all),
  );
  if (all['status'] === 'validated') await recordPassedValidation(migratorUrl, tenantId, id);
  return id;
}

/**
 * The validation job's verdict for a validated invoice: passed, with the master data of the tenant as it is now.
 * finalize_invoice refuses an invoice without it (the seller snapshot must be the validated seller).
 */
export async function recordPassedValidation(
  migratorUrl: string,
  tenantId: string,
  invoiceId: string,
): Promise<void> {
  await asRole(
    migratorUrl,
    `INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, master_updated_at)
     SELECT $1, $2, i.review_round, 'passed', m.updated_at
       FROM invoices i JOIN tenant_master_data m ON m.tenant_id = i.tenant_id
      WHERE i.tenant_id = $1 AND i.id = $2 AND i.review_round >= 1
     ON CONFLICT DO NOTHING`,
    [tenantId, invoiceId],
  );
}

/**
 * Inserts `count` validated invoices dated in `year` over ONE connection, in one statement. Opening one connection
 * per invoice in parallel exhausts max_connections (CI failure on PR #13).
 */
export async function insertValidated(
  migratorUrl: string,
  tenantId: string,
  count: number,
  year: number,
): Promise<string[]> {
  const r = await asRole<{ id: string }>(
    migratorUrl,
    `WITH ins AS (
       INSERT INTO invoices (tenant_id, status, document_type, draft, review_round)
       SELECT $1, 'validated', '380', $2, 1 FROM generate_series(1, $3)
       RETURNING id),
     val AS (
       INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, master_updated_at)
       SELECT $1, ins.id, 1, 'passed', m.updated_at FROM ins, tenant_master_data m WHERE m.tenant_id = $1)
     SELECT id FROM ins`,
    [tenantId, validatedDraft(year), count],
  );
  return r.rows.map((row) => row.id);
}

/** A validated invoice dated in `year`, ready to be finalized. */
export const validatedDraft = (year: number): Record<string, unknown> => ({
  ...sampleDraft(),
  issueDate: `${String(year)}-06-15`,
});

/** Columns of an invoice that is already finalized (or later), as finalize_invoice would leave it. */
export const frozenColumns = (
  status: 'finalized' | 'sent',
  number: string,
): Record<string, unknown> => ({
  status,
  invoice_number: number,
  number_year: Number(number.slice(3, 7)),
  artifacts_status: 'pending',
  seller_snapshot: JSON.stringify(DEMO_MASTER_DATA),
});
