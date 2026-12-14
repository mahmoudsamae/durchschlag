import { randomUUID } from 'node:crypto';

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
  const names = Object.keys(all);
  await asRole(
    migratorUrl,
    `INSERT INTO invoices (${names.join(', ')}) VALUES (${names.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(all),
  );
  return id;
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
});
