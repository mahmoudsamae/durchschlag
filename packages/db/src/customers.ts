import {
  type Customer,
  customerMatchKey,
  CustomerSchema,
  matchCustomer,
  normalizeVatId,
  REFERENCE_KINDS,
  type ReferenceKind,
  type SkontoLevel,
  SkontoSchema,
} from '@durchschlag/core';

import { UUID, type Tx } from './db.js';

// The customer register (ADR-0020). Every query runs inside `withTenant`, so RLS hides other companies and an advisor
// can read but not write. There is no delete: a customer is archived. Keyset pagination, never OFFSET (ADR-0018).

export const CUSTOMER_PAGE_SIZE = 50;

export class InvalidCustomerError extends Error {
  override name = 'InvalidCustomerError';
  constructor(readonly paths: readonly string[]) {
    super(`invalid customer: ${paths.join(', ')}`);
  }
}

export interface CustomerRecord {
  readonly id: string;
  readonly name: string;
  readonly address: {
    readonly street: string;
    readonly postalCode: string;
    readonly city: string;
    readonly country: string;
  };
  readonly vatId: string | null;
  readonly email: string | null;
  readonly buyerReference: string | null;
  readonly referenceKind: ReferenceKind | null;
  readonly defaultFormat: 'zugferd' | 'xrechnung';
  readonly paymentDays: number | null;
  readonly paymentTerms: string | null;
  readonly skonto: readonly SkontoLevel[];
  readonly archived: boolean;
}

interface CustomerRow {
  id: string;
  name: string;
  address: Record<string, unknown>;
  vat_id: string | null;
  email: string | null;
  buyer_reference: string | null;
  reference_kind: string | null;
  default_format: string;
  payment_days: number | null;
  payment_terms: string | null;
  skonto: unknown;
  match_key: string;
  archived_at: Date | null;
}

const COLUMNS = `id, name, address, vat_id, email, buyer_reference, reference_kind, default_format, payment_days,
  payment_terms, skonto, match_key, archived_at`;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function toRecord(row: CustomerRow): CustomerRecord {
  const skonto = SkontoSchema.safeParse(row.skonto);
  return {
    id: row.id,
    name: row.name,
    // Rows from before 0019 have an empty address.
    address: {
      street: text(row.address['street']),
      postalCode: text(row.address['postalCode']),
      city: text(row.address['city']),
      country: text(row.address['country']),
    },
    vatId: row.vat_id,
    email: row.email,
    buyerReference: row.buyer_reference,
    referenceKind: REFERENCE_KINDS.find((k) => k === row.reference_kind) ?? null,
    defaultFormat: row.default_format === 'xrechnung' ? 'xrechnung' : 'zugferd',
    paymentDays: row.payment_days,
    paymentTerms: row.payment_terms,
    skonto: skonto.success ? skonto.data : [],
    archived: row.archived_at !== null,
  };
}

function values(input: Customer): unknown[] {
  const parsed = CustomerSchema.safeParse(input);
  if (!parsed.success)
    throw new InvalidCustomerError(parsed.error.issues.map((i) => i.path.join('.')));
  const c = parsed.data;
  return [
    c.name,
    c.address,
    c.vatId ?? null,
    c.email ?? null,
    c.buyerReference ?? null,
    c.referenceKind ?? null,
    c.defaultFormat,
    c.paymentDays ?? null,
    c.paymentTerms ?? null,
    JSON.stringify(c.skonto),
    customerMatchKey(c.name),
  ];
}

export async function createCustomer(tx: Tx, input: Customer): Promise<string> {
  const r = await tx.query<{ id: string }>(
    `INSERT INTO customers (tenant_id, name, address, vat_id, email, buyer_reference, reference_kind, default_format,
                            payment_days, payment_terms, skonto, match_key)
     VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id`,
    values(input),
  );
  const id = r.rows[0]?.id;
  if (id === undefined) throw new Error('insert returned no id');
  return id;
}

/** False when the customer is not the company's (or the caller may not write). */
export async function updateCustomer(tx: Tx, id: string, input: Customer): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const r = await tx.query(
    `UPDATE customers
        SET name = $2, address = $3, vat_id = $4, email = $5, buyer_reference = $6, reference_kind = $7,
            default_format = $8, payment_days = $9, payment_terms = $10, skonto = $11, match_key = $12
      WHERE id = $1`,
    [id, ...values(input)],
  );
  return r.rowCount === 1;
}

/** Archive or restore. False when nothing changed. */
export async function setCustomerArchived(tx: Tx, id: string, archived: boolean): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const r = await tx.query(
    archived
      ? `UPDATE customers SET archived_at = now() WHERE id = $1 AND archived_at IS NULL`
      : `UPDATE customers SET archived_at = NULL WHERE id = $1 AND archived_at IS NOT NULL`,
    [id],
  );
  return r.rowCount === 1;
}

export async function getCustomer(tx: Tx, id: string): Promise<CustomerRecord | null> {
  if (!UUID.test(id)) return null;
  const r = await tx.query<CustomerRow>(`SELECT ${COLUMNS} FROM customers WHERE id = $1`, [id]);
  return r.rows[0] ? toRecord(r.rows[0]) : null;
}

export interface CustomerListQuery {
  readonly q?: string;
  readonly archived?: boolean;
  readonly after?: string;
  readonly limit?: number;
}

export interface CustomerListPage {
  readonly rows: CustomerRecord[];
  readonly next: string | null;
}

const likeEscape = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');

/** The cursor is the id of the last row: its sort key is read back, so the key is computed in one place only. */
export async function listCustomers(tx: Tx, query: CustomerListQuery): Promise<CustomerListPage> {
  const limit = Math.min(Math.max(query.limit ?? CUSTOMER_PAGE_SIZE, 1), CUSTOMER_PAGE_SIZE);
  const params: unknown[] = [];
  const where = [query.archived === true ? 'archived_at IS NOT NULL' : 'archived_at IS NULL'];
  const q = query.q?.trim() ?? '';
  if (q.length > 0 && q.length <= 100) {
    params.push(`%${likeEscape(q)}%`);
    where.push(`name ILIKE $${String(params.length)} ESCAPE '\\'`);
  }
  if (query.after !== undefined && UUID.test(query.after)) {
    params.push(query.after);
    where.push(
      `(lower(name), id) > (SELECT lower(c.name), c.id FROM customers c WHERE c.id = $${String(params.length)})`,
    );
  }
  params.push(limit + 1);
  const r = await tx.query<CustomerRow>(
    `SELECT ${COLUMNS} FROM customers WHERE ${where.join(' AND ')}
      ORDER BY lower(name), id LIMIT $${String(params.length)}`,
    params,
  );
  const rows = r.rows.slice(0, limit).map(toRecord);
  return { rows, next: r.rows.length > limit ? (rows[rows.length - 1]?.id ?? null) : null };
}

/** The active customer a buyer points at (core's `matchCustomer`), or null. A suggestion, never applied by itself. */
export async function findCustomerMatch(
  tx: Tx,
  buyer: { readonly name: string; readonly postalCode: string; readonly vatId: string },
): Promise<CustomerRecord | null> {
  const r = await tx.query<CustomerRow>(
    `SELECT ${COLUMNS} FROM customers
      WHERE archived_at IS NULL AND ((vat_id = $1 AND $1 <> '') OR (match_key = $2 AND $2 <> ''))
      LIMIT 50`,
    [normalizeVatId(buyer.vatId), customerMatchKey(buyer.name)],
  );
  const id = matchCustomer(
    buyer,
    r.rows.map((row) => ({
      id: row.id,
      matchKey: row.match_key,
      postalCode: text(row.address['postalCode']),
      vatId: row.vat_id ?? undefined,
    })),
  );
  const found = r.rows.find((row) => row.id === id);
  return found ? toRecord(found) : null;
}
