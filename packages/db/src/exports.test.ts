import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDb, type Tx } from './db.js';
import { ExportRefusedError, getExport, listExportInvoiceIds, requestExport } from './exports.js';
import { deleteTemplate, listTemplates, saveTemplate } from './extraction.js';
import { insertAs } from './test-support/invoices.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';
import { frozenColumns } from './test-support/invoices.js';

const env = inject('db');
const db = createDb(env.appUrl);
let w: World;

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await db.close();
});

const as =
  (user: string) =>
  <T>(fn: (tx: Tx) => Promise<T>) =>
    db.withTenant({ tenantId: w.tenantA, userId: user }, fn);

describe('exports and templates', () => {
  it('refuses an empty export and lets an advisor request one', async () => {
    await expect(
      as(w.advisorA)((tx) =>
        requestExport(tx, { kind: 'csv', from: '2026-01-01', to: '2026-12-31' }),
      ),
    ).rejects.toBeInstanceOf(ExportRefusedError);
  });

  it('includes a ready finalized invoice for an advisor', async () => {
    const id = await insertAs(
      env.migratorUrl,
      w.tenantA,
      frozenColumns('finalized', 'RE-2026-0099'),
    );
    const sha = 'c'.repeat(64);
    await asRole(
      env.migratorUrl,
      `INSERT INTO invoice_artifacts (tenant_id, invoice_id, kind, format, sha256, size_bytes, storage_key)
       VALUES ($1, $2, 'pdf', 'zugferd', $3, 12, $4)`,
      [w.tenantA, id, sha, `${w.tenantA}/artifacts/${sha}.pdf`],
    );
    await asRole(env.migratorUrl, `UPDATE invoices SET artifacts_status = 'ready' WHERE id = $1`, [
      id,
    ]);
    const exportId = await as(w.advisorA)((tx) => requestExport(tx, { kind: 'gobd', ids: [id] }));
    expect(exportId).toMatch(/^[0-9a-f-]{36}$/);
    const other = await db.withTenant({ tenantId: w.tenantB, userId: w.ownerB }, (tx) =>
      tx.query('SELECT id FROM exports WHERE id = $1', [exportId]),
    );
    expect(other.rowCount).toBe(0);
  });

  it('counts invoices, not their files: the number at request time is the number of exported invoices', async () => {
    const ids: string[] = [];
    for (const [number, digit] of [
      ['RE-2026-0301', '1'],
      ['RE-2026-0302', '2'],
    ] as const) {
      const id = await insertAs(env.migratorUrl, w.tenantA, {
        ...frozenColumns('finalized', number),
        with_xrechnung: true,
      });
      for (const [kind, format] of [
        ['pdf', 'zugferd'],
        ['xml', 'xrechnung'],
      ] as const) {
        const sha = digit.repeat(63) + (kind === 'pdf' ? 'a' : 'b');
        await asRole(
          env.migratorUrl,
          `INSERT INTO invoice_artifacts (tenant_id, invoice_id, kind, format, sha256, size_bytes, storage_key)
           VALUES ($1, $2, $3, $4, $5, 12, $6)`,
          [w.tenantA, id, kind, format, sha, `${w.tenantA}/artifacts/${sha}.${kind}`],
        );
      }
      await asRole(
        env.migratorUrl,
        `UPDATE invoices SET artifacts_status = 'ready' WHERE id = $1`,
        [id],
      );
      ids.push(id);
    }
    // Neither a draft nor an invoice whose files are not finished is exported, so neither is counted.
    const draft = await insertAs(env.migratorUrl, w.tenantA, {});
    const unfinished = await insertAs(
      env.migratorUrl,
      w.tenantA,
      frozenColumns('finalized', 'RE-2026-0303'),
    );

    for (const [selection, count] of [
      [ids.slice(0, 1), 1],
      [[...ids, draft, unfinished], 2],
    ] as const) {
      const exportId = await as(w.ownerA)((tx) =>
        requestExport(tx, { kind: 'gobd', ids: selection }),
      );
      const seen = await as(w.ownerA)(async (tx) => ({
        record: await getExport(tx, exportId),
        invoices: await listExportInvoiceIds(tx, exportId),
        audit: await tx.query<{ count: string }>(
          "SELECT payload->>'count' AS count FROM audit_log WHERE target_id = $1 AND action = 'export.created'",
          [exportId],
        ),
      }));
      expect(seen.record?.invoiceCount).toBe(count);
      expect(seen.invoices).toHaveLength(count);
      expect(seen.audit.rows[0]?.count).toBe(String(count));
    }
  });

  it('lets a member delete a template and refuses an advisor', async () => {
    const saved = await as(w.memberA)((tx) =>
      saveTemplate(tx, {
        fingerprint: 'd'.repeat(64),
        mapping: { v: 1 },
        engineVersion: 'rules-1',
      }),
    );
    expect(await as(w.advisorA)((tx) => deleteTemplate(tx, saved.id))).toBe(false);
    expect((await as(w.memberA)((tx) => listTemplates(tx))).some((t) => t.id === saved.id)).toBe(
      true,
    );
    expect(await as(w.memberA)((tx) => deleteTemplate(tx, saved.id))).toBe(true);
  });

  it('the app role cannot insert into exports directly', async () => {
    expect(
      await sqlState(
        as(w.ownerA)((tx) =>
          tx.query(`INSERT INTO exports (tenant_id, kind) VALUES ($1, 'csv')`, [w.tenantA]),
        ),
      ),
    ).toBe('42501');
  });
});
