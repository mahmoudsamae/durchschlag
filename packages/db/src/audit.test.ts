import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import {
  AUDIT_GENESIS_HASH,
  auditHead,
  canonicalPayload,
  readAuditChain,
  recordDownload,
  verifyAuditChain,
  verifyTenantAudit,
} from './audit.js';
import { createDb, type Tx } from './db.js';
import { createCorrection } from './finalize.js';
import { finalizeInvoice } from './invoices.js';
import { DEMO_MASTER_DATA } from './seed-demo.js';
import { insertAs, validatedDraft } from './test-support/invoices.js';
import { asRole, sqlState } from './test-support/seed.js';

// The audit chain (ADR-0017): events from triggers, hashes computed in SQL and checked in TypeScript, tampering
// found. Each test works in its own tenant, so the chains never interfere.
const env = inject('db');
const db = createDb(env.appUrl, { max: 20 });

afterAll(async () => {
  await db.close();
});
beforeAll(() => undefined);

async function tenantWithOwner(): Promise<{ tenant: string; owner: string }> {
  const tenant = randomUUID();
  const owner = randomUUID();
  await asRole(env.migratorUrl, 'INSERT INTO tenants (id, name) VALUES ($1, $2)', [
    tenant,
    'Audit',
  ]);
  await asRole(
    env.migratorUrl,
    `INSERT INTO users (id, email) VALUES ($1::uuid, $1::text || '@example.test')`,
    [owner],
  );
  await asRole(
    env.migratorUrl,
    `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [tenant, owner],
  );
  await asRole(
    env.migratorUrl,
    'INSERT INTO tenant_master_data (tenant_id, master) VALUES ($1, $2)',
    [tenant, JSON.stringify(DEMO_MASTER_DATA)],
  );
  return { tenant, owner };
}
const as = <T>(tenant: string, owner: string, fn: (tx: Tx) => Promise<T>) =>
  db.withTenant({ tenantId: tenant, userId: owner }, fn);

/** A chain with a few real events: membership, master data, a finalized invoice, its Storno. */
async function tenantWithHistory() {
  const { tenant, owner } = await tenantWithOwner();
  const id = await insertAs(env.migratorUrl, tenant, {
    status: 'validated',
    draft: validatedDraft(2024),
  });
  await as(tenant, owner, (tx) => finalizeInvoice(tx, id));
  await as(tenant, owner, (tx) => createCorrection(tx, id, 'Storno'));
  return { tenant, owner, id };
}

const actions = async (tenant: string, owner: string) =>
  (await as(tenant, owner, readAuditChain)).map((e) => e.action);

describe('what is logged', () => {
  it('membership, master data, finalize and Storno, in order, with the actor from the context', async () => {
    const { tenant, owner } = await tenantWithHistory();
    expect(await actions(tenant, owner)).toEqual([
      'member.added',
      'masterdata.created',
      'invoice.finalized',
      'invoice.correction_created',
    ]);
    const chain = await as(tenant, owner, readAuditChain);
    expect(chain.find((e) => e.action === 'invoice.correction_created')?.actorKind).toBe('user');
    expect(chain.find((e) => e.action === 'invoice.correction_created')?.actorId).toBe(owner);
    // Not the actor of the migrator-side setup rows: no user in that context.
    expect(chain[0]?.actorKind).toBe('system');
    expect(chain[2]?.payload).toMatchObject({ number: 'RE-2024-0001', type: '380' });
  });

  it('an IBAN change is logged masked, never in clear', async () => {
    const { tenant, owner } = await tenantWithOwner();
    const changed = {
      ...DEMO_MASTER_DATA,
      payment: { ...DEMO_MASTER_DATA.payment, iban: 'DE02120300000000202051' },
    };
    await as(tenant, owner, (tx) =>
      tx.query('UPDATE tenant_master_data SET master = $1', [JSON.stringify(changed)]),
    );
    const event = (await as(tenant, owner, readAuditChain)).find(
      (e) => e.action === 'masterdata.changed',
    );
    expect(event?.payload['ibanNew']).toBe('******************2051');
    expect(event?.payload['payment']).toBe('changed');
    expect(JSON.stringify(event)).not.toContain('DE0212030000');
  });

  it('a download is logged for a member who can read, not for another tenant', async () => {
    const { tenant, owner, id } = await tenantWithHistory();
    const artifact = randomUUID();
    await asRole(
      env.migratorUrl,
      `INSERT INTO invoice_artifacts (tenant_id, id, invoice_id, kind, format, sha256, size_bytes, storage_key)
       VALUES ($1, $2, $3, 'xml', 'xrechnung', repeat('a', 64), 10, $4)`,
      [tenant, artifact, id, `${tenant}/x.xml`],
    );
    expect(await as(tenant, owner, (tx) => recordDownload(tx, artifact))).toBe(true);
    const other = await tenantWithOwner();
    expect(await as(other.tenant, other.owner, (tx) => recordDownload(tx, artifact))).toBe(false);
    const last = (await as(tenant, owner, readAuditChain)).at(-1);
    expect(last).toMatchObject({ action: 'artifact.downloaded', targetId: artifact });
    expect(last?.payload).toEqual({ kind: 'xml', invoice: id });
  });
});

describe('the chain', () => {
  it('TypeScript recomputes every hash the database wrote, and the head matches', async () => {
    const { tenant, owner } = await tenantWithHistory();
    const verdict = await as(tenant, owner, verifyTenantAudit);
    expect(verdict).toMatchObject({ ok: true, count: 4 });
    const chain = await as(tenant, owner, readAuditChain);
    expect(chain[0]?.prevHash).toBe(AUDIT_GENESIS_HASH);
    expect(await as(tenant, owner, auditHead)).toEqual({ seq: 4, hash: chain[3]?.hash });
  });

  it('canonical payload sorts keys bytewise', () => {
    expect(canonicalPayload({ b: '2', a: '1', B: '0' })).toBe('{"B":"0","a":"1","b":"2"}');
  });

  it('the database refuses free text and personal data in a payload', async () => {
    const { tenant } = await tenantWithOwner();
    for (const bad of [
      { note: 'Max Mustermann, Hauptstr. 1' },
      { a: 'ä' },
      { k: 'x'.repeat(101) },
    ]) {
      expect(
        await sqlState(
          asRole(
            env.migratorUrl,
            `SELECT app.audit_append($1, 'invoice.finalized', 'invoice', NULL, $2::jsonb)`,
            [tenant, JSON.stringify(bad)],
          ),
        ),
      ).toBe('22023');
    }
  });

  it('50 concurrent finalizations and corrections still make exactly one chain', async () => {
    const { tenant, owner } = await tenantWithOwner();
    const ids = await Promise.all(
      Array.from({ length: 25 }, () =>
        insertAs(env.migratorUrl, tenant, { status: 'validated', draft: validatedDraft(2024) }),
      ),
    );
    await Promise.all(ids.map((id) => as(tenant, owner, (tx) => finalizeInvoice(tx, id))));
    await Promise.all(
      ids.slice(0, 10).map((id) => as(tenant, owner, (tx) => createCorrection(tx, id, 'x'))),
    );
    const verdict = await as(tenant, owner, verifyTenantAudit);
    expect(verdict).toMatchObject({ ok: true, count: 2 + 25 + 10 });
  });
});

describe('tampering is detected', () => {
  /** Applies a change to the rows with the append-only trigger switched off, as someone with table rights could. */
  async function tamper(sql: string, values: unknown[]): Promise<void> {
    await asRole(env.migratorUrl, 'ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only');
    try {
      await asRole(env.migratorUrl, sql, values);
    } finally {
      await asRole(env.migratorUrl, 'ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only');
    }
  }

  it('a changed row', async () => {
    const { tenant, owner } = await tenantWithHistory();
    await tamper(
      `UPDATE audit_log SET payload = '{"number":"RE-2024-0099","type":"380"}' WHERE tenant_id = $1 AND seq = 3`,
      [tenant],
    );
    expect(await as(tenant, owner, verifyTenantAudit)).toEqual({
      ok: false,
      seq: 3,
      reason: 'hash',
    });
  });

  it('a deleted row in the middle', async () => {
    const { tenant, owner } = await tenantWithHistory();
    await tamper('DELETE FROM audit_log WHERE tenant_id = $1 AND seq = 2', [tenant]);
    expect(await as(tenant, owner, verifyTenantAudit)).toEqual({
      ok: false,
      seq: 2,
      reason: 'gap',
    });
  });

  it('a reordered pair (seq swapped)', async () => {
    const { tenant, owner } = await tenantWithHistory();
    // Two steps, because the primary key is checked row by row: move both away, then back swapped.
    await tamper(
      `UPDATE audit_log SET seq = seq + 100 WHERE tenant_id = '${tenant}' AND seq IN (2, 3);
       UPDATE audit_log SET seq = CASE seq WHEN 102 THEN 3 ELSE 2 END WHERE tenant_id = '${tenant}' AND seq IN (102, 103)`,
      [],
    );
    const verdict = await as(tenant, owner, verifyTenantAudit);
    expect(verdict).toEqual({ ok: false, seq: 2, reason: 'link' });
  });

  it('rows cut off at the end: found with the head the database keeps, and with a head from an outside copy', async () => {
    const { tenant, owner } = await tenantWithHistory();
    const outside = await as(tenant, owner, auditHead);
    await tamper('DELETE FROM audit_log WHERE tenant_id = $1 AND seq = 4', [tenant]);
    expect(await as(tenant, owner, verifyTenantAudit)).toMatchObject({ ok: false, reason: 'head' });
    // Someone with full rights also rewrites the head the database keeps: only the outside copy still proves it.
    await asRole(
      env.migratorUrl,
      `UPDATE audit_heads SET seq = 3, hash = (SELECT hash FROM audit_log WHERE tenant_id = $1 AND seq = 3) WHERE tenant_id = $1`,
      [tenant],
    );
    expect(await as(tenant, owner, verifyTenantAudit)).toMatchObject({ ok: true });
    const rows = await as(tenant, owner, readAuditChain);
    expect(verifyAuditChain(rows, outside ?? undefined)).toMatchObject({
      ok: false,
      reason: 'head',
    });
  });

  it('a rebuilt chain is NOT detected without an outside copy (the limit the ADR states)', async () => {
    const { tenant, owner } = await tenantWithHistory();
    const outside = await as(tenant, owner, auditHead);
    const rows = await as(tenant, owner, readAuditChain);
    // Someone with full rights recomputes every hash after changing row 3: internally consistent again.
    const forged = rows.map((r) => ({ ...r }));
    forged[2] = {
      ...(forged[2] as (typeof rows)[number]),
      payload: { number: 'RE-2024-0099', type: '380' },
    };
    const { hashEvent } = await import('./audit.js');
    let prev = AUDIT_GENESIS_HASH;
    const rebuilt = forged.map((r) => {
      const next = { ...r, prevHash: prev };
      const hash = hashEvent(next);
      prev = hash;
      return { ...next, hash };
    });
    expect(verifyAuditChain(rebuilt)).toMatchObject({ ok: true });
    expect(verifyAuditChain(rebuilt, outside ?? undefined)).toMatchObject({
      ok: false,
      reason: 'head',
    });
  });

  it('the runtime roles cannot change or delete the log, and the table cannot be emptied', async () => {
    const { tenant, owner } = await tenantWithHistory();
    for (const sql of [
      'UPDATE audit_log SET action = action',
      'DELETE FROM audit_log',
      'TRUNCATE audit_log',
      `INSERT INTO audit_log (tenant_id, seq, at_ms, actor_kind, action, target_type, payload, prev_hash, hash) VALUES (gen_random_uuid(), 1, 1, 'system', 'a.b', 'tenant', '{}', repeat('0', 64), repeat('0', 64))`,
    ]) {
      expect(await sqlState(as(tenant, owner, (tx) => tx.query(sql))), sql).toBe('42501');
    }
    for (const sql of [
      'UPDATE audit_log SET action = action',
      'DELETE FROM audit_log',
      'TRUNCATE audit_log',
    ]) {
      expect(await sqlState(asRole(env.migratorUrl, sql)), sql).toBe('55000');
    }
    expect(await as(tenant, owner, verifyTenantAudit)).toMatchObject({ ok: true });
  });

  it('another tenant sees none of the rows', async () => {
    const { tenant } = await tenantWithHistory();
    const other = await tenantWithOwner();
    const rows = await as(other.tenant, other.owner, readAuditChain);
    expect(rows.every((r) => r.tenantId === other.tenant)).toBe(true);
    expect(rows.some((r) => r.tenantId === tenant)).toBe(false);
  });
});

describe('the timeline of one invoice', () => {
  it('lists its events and the downloads of its files, newest first, and nothing of other invoices', async () => {
    const { listInvoiceAudit } = await import('./audit.js');
    const { tenant, owner, id } = await tenantWithHistory();
    const other = await insertAs(env.migratorUrl, tenant, {
      status: 'validated',
      draft: validatedDraft(2024),
    });
    await as(tenant, owner, (tx) => finalizeInvoice(tx, other));
    const artifact = randomUUID();
    await asRole(
      env.migratorUrl,
      `INSERT INTO invoice_artifacts (tenant_id, id, invoice_id, kind, format, sha256, size_bytes, storage_key)
       VALUES ($1, $2, $3, 'xml', 'xrechnung', repeat('a', 64), 10, $4)`,
      [tenant, artifact, id, `${tenant}/x.xml`],
    );
    await as(tenant, owner, (tx) => recordDownload(tx, artifact));
    const events = await as(tenant, owner, (tx) => listInvoiceAudit(tx, id));
    expect(events.map((e) => e.action)).toEqual(['artifact.downloaded', 'invoice.finalized']);
    expect(events.every((e) => e.targetId === id || e.payload['invoice'] === id)).toBe(true);
  });
});
