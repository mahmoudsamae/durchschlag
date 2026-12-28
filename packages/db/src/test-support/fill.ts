import pg from 'pg';

import { DEMO_MASTER_DATA } from '../seed-demo.js';
import { sampleDraft } from './seed.js';

// Rows in EVERY table that belongs to a tenant, written by the owner of the tables. For the proof that deleting a
// sandbox leaves nothing behind and touches nobody else (demo.test.ts).

const H = 'a'.repeat(64);

/** Refused by the database for a sandbox, so a purge test cannot fill them (a test proves the refusal). */
export const REFUSED_FOR_DEMO = ['invites', 'billing_customers'] as const;

/** Every table of the schema with a tenant_id, read from the catalog: a new table cannot be forgotten. */
export async function tenantTables(client: pg.Client): Promise<string[]> {
  const r = await client.query<{ t: string }>(
    `SELECT table_name AS t FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id' ORDER BY 1`,
  );
  return r.rows.map((row) => row.t);
}

export async function withClient<T>(url: string, fn: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** One row (at least) in every tenant table, including finalized, append-only and exported ones. */
export async function fillTenant(client: pg.Client, tenantId: string): Promise<void> {
  const q = async (sql: string, more: unknown[] = []): Promise<string> =>
    (await client.query<{ id: string }>(sql, [tenantId, ...more])).rows[0]?.id ?? '';
  const master = JSON.stringify(DEMO_MASTER_DATA);
  await q(
    `INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [master],
  );
  await q(`INSERT INTO master_data_audit (tenant_id, field) VALUES ($1, 'iban')`);
  const customer = await q(
    `INSERT INTO customers (tenant_id, name) VALUES ($1, 'Kunde') RETURNING id`,
  );
  const document = await q(
    `INSERT INTO documents (tenant_id, sha256, mime, size_bytes, display_name, storage_key)
     VALUES ($1, $2, 'application/pdf', 1, 'a.pdf', $1::uuid::text || '/' || $2) RETURNING id`,
    [H],
  );
  const invoice = await q(
    `INSERT INTO invoices (tenant_id, customer_id, document_type, draft, status, invoice_number, number_year,
                           artifacts_status, seller_snapshot, source_document_id)
     VALUES ($1, $2, '380', $3, 'finalized', 'RE-2026-0001', 2026, 'pending', $4, $5) RETURNING id`,
    [customer, sampleDraft(), master, document],
  );
  await q(
    `INSERT INTO invoice_counters (tenant_id, kind, year, last_number) VALUES ($1, '380', 2026, 1)`,
  );
  await q(
    `INSERT INTO invoice_validations (tenant_id, invoice_id, round, outcome, master_updated_at)
     VALUES ($1, $2, 1, 'passed', now())`,
    [invoice],
  );
  await q(
    `INSERT INTO invoice_artifacts (tenant_id, invoice_id, kind, format, sha256, size_bytes, storage_key)
     VALUES ($1, $2, 'xml', 'xrechnung', $3, 1, $1::uuid::text || '/artifacts/x.xml')`,
    [invoice, H],
  );
  await q(
    `INSERT INTO number_range_prefixes (tenant_id, kind, valid_from_year, prefix) VALUES ($1, '380', 2026, 'RE')`,
  );
  await q(
    `INSERT INTO number_range_starts (tenant_id, kind, year, first_number) VALUES ($1, '380', 2026, 1)`,
  );
  await q(`INSERT INTO jobs (tenant_id, type, dedupe_key) VALUES ($1, 'noop', 'fill')`);
  await q(
    `INSERT INTO templates (tenant_id, fingerprint, mapping, engine_version) VALUES ($1, $2, '{}', 'v1')`,
    [H],
  );
  await q(
    `INSERT INTO extractions (tenant_id, document_id, tier, result, provenance, engine_version, duration_ms)
     VALUES ($1, $2, 'rules', '{}', '{}', 'v1', 1)`,
    [document],
  );
  await q(
    `INSERT INTO ai_calls (tenant_id, document_id, tier, provider, model, prompt_version, prompt_hash, input_hash,
                           redactions, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, cost_micros,
                           latency_ms, outcome, code, synthetic)
     VALUES ($1, $2, 'ai_small', 'recorded', 'm', 'v1', $3, $3, 0, 0, 0, 0, 0, 0, 0, 'failed', 'timeout', true)`,
    [document, H],
  );
  await q(`INSERT INTO ai_budget_month (tenant_id, month) VALUES ($1, '2026-12-01')`);
  await q(
    `INSERT INTO ai_reservations (tenant_id, day, month, micros) VALUES ($1, '2026-12-01', '2026-12-01', 1)`,
  );
  await q(
    `INSERT INTO subscriptions (tenant_id, stripe_subscription_id, plan, status, fetched_at)
     VALUES ($1, 'sub_1', 'pro', 'active', now())`,
  );
  await q(
    `INSERT INTO stripe_events (event_id, tenant_id, type, stripe_customer_id, created)
     VALUES ('evt_' || replace($1::uuid::text, '-', ''), $1, 'invoice.paid', 'cus_1', now())`,
  );
  const incoming = await q(
    `INSERT INTO incoming_invoices (tenant_id, document_id, syntax, xml_sha256, xml_size_bytes, xml_storage_key, content)
     VALUES ($1, $2, 'cii', $3, 1, $1::uuid::text || '/incoming/' || $3 || '.xml', '{}') RETURNING id`,
    [document, H],
  );
  await q(
    `INSERT INTO incoming_files (tenant_id, document_id, outcome, incoming_id) VALUES ($1, $2, 'recorded', $3)`,
    [document, incoming],
  );
  await q(
    `INSERT INTO incoming_validations (tenant_id, incoming_id, verdict) VALUES ($1, $2, 'valid')`,
    [incoming],
  );
  await q(
    `INSERT INTO onboarding_marks (tenant_id, user_id, kind)
     SELECT $1, user_id, 'dismissed' FROM memberships WHERE tenant_id = $1 LIMIT 1`,
  );
  const exported = await q(
    `INSERT INTO exports (tenant_id, kind) VALUES ($1, 'gobd') RETURNING id`,
  );
  await q(`INSERT INTO export_invoices (tenant_id, export_id, invoice_id) VALUES ($1, $2, $3)`, [
    exported,
    invoice,
  ]);
  await q(`INSERT INTO export_incoming (tenant_id, export_id, incoming_id) VALUES ($1, $2, $3)`, [
    exported,
    incoming,
  ]);
}

/** Number of rows and one hash over all of them, per table, for one tenant (and its users and sandbox). */
export async function snapshot(
  client: pg.Client,
  tenantId: string,
): Promise<Record<string, { rows: number; hash: string | null }>> {
  const out: Record<string, { rows: number; hash: string | null }> = {};
  const take = async (name: string, from: string) => {
    const r = await client.query<{ rows: number; hash: string | null }>(
      `SELECT count(*)::int AS rows, md5(string_agg(t::text, '|' ORDER BY t::text)) AS hash FROM ${from}`,
      [tenantId],
    );
    out[name] = r.rows[0] ?? { rows: 0, hash: null };
  };
  for (const table of await tenantTables(client))
    await take(table, `(SELECT * FROM ${table} WHERE tenant_id = $1) t`);
  await take('tenants', '(SELECT * FROM tenants WHERE id = $1) t');
  await take(
    'users',
    '(SELECT * FROM users WHERE id IN (SELECT user_id FROM memberships WHERE tenant_id = $1)) t',
  );
  return out;
}
