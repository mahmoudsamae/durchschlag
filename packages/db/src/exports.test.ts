import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDb, type Tx } from './db.js';
import { ExportRefusedError, requestExport } from './exports.js';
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
