import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDb, createWorkerDb, requestExport } from '@durchschlag/db';
import { EXPORT_ZIP_LIMITS, inspectZipFile } from '@durchschlag/ooxml';
import { artifactKey, createLocalStorage, keyPath } from '@durchschlag/storage';
import { afterAll, describe, expect, it } from 'vitest';

import { createExportHandler } from './export.js';
import { createRunner } from './runner.js';
import { env, seedTenant, sql } from './test-support.js';

const app = createDb(env.appUrl, { max: 4 });
const workerDb = createWorkerDb(env.workerUrl, { max: 4 });
const root = mkdtempSync(join(tmpdir(), 'durchschlag-export-'));
const storage = createLocalStorage(root);
const DRAFT = JSON.stringify({
  documentType: '380',
  issueDate: '2026-12-14',
  buyer: {
    name: 'Café Beispiel GmbH',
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
});
const SNAPSHOT = JSON.stringify({
  seller: {
    name: 'Demo-Mandant Muster GmbH',
    address: { street: 'Beispielallee 7', postalCode: '93047', city: 'Regensburg', country: 'DE' },
    vatId: 'DE123456788',
  },
  payment: { meansCode: '58', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' },
});

afterAll(async () => {
  await app.close();
  await workerDb.close();
  rmSync(root, { recursive: true, force: true });
});

async function readyInvoice(
  tenantId: string,
  number: string,
  options: { status?: 'finalized' | 'cancelled'; type?: '380' | '381'; cancelledBy?: string } = {},
) {
  const id = randomUUID();
  const status = options.status ?? 'finalized';
  await sql(
    env.migratorUrl,
    `INSERT INTO invoices (tenant_id, id, status, document_type, draft, invoice_number, number_year,
                           artifacts_status, seller_snapshot, cancelled_by_invoice_id, with_xrechnung)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, 2026, 'pending', $7::jsonb, $8, true)`,
    [
      tenantId,
      id,
      status,
      options.type ?? '380',
      DRAFT,
      number,
      SNAPSHOT,
      options.cancelledBy ?? null,
    ],
  );
  const pdf = Buffer.from(`%PDF-${number}`);
  const sha = createHash('sha256').update(pdf).digest('hex');
  await storage.write(artifactKey(tenantId, sha, 'pdf'), pdf);
  await sql(
    env.migratorUrl,
    `INSERT INTO invoice_artifacts (tenant_id, invoice_id, kind, format, sha256, size_bytes, storage_key)
     VALUES ($1, $2, 'pdf', 'zugferd', $3, $4, $5)`,
    [tenantId, id, sha, pdf.length, artifactKey(tenantId, sha, 'pdf')],
  );
  // Two files per invoice, as for a real XRechnung: a count of files would be twice the count of invoices.
  const xml = Buffer.from(`<invoice number="${number}"/>`);
  const xmlSha = createHash('sha256').update(xml).digest('hex');
  await storage.write(artifactKey(tenantId, xmlSha, 'xml'), xml);
  await sql(
    env.migratorUrl,
    `INSERT INTO invoice_artifacts (tenant_id, invoice_id, kind, format, sha256, size_bytes, storage_key)
     VALUES ($1, $2, 'xml', 'xrechnung', $3, $4, $5)`,
    [tenantId, id, xmlSha, xml.length, artifactKey(tenantId, xmlSha, 'xml')],
  );
  await sql(env.migratorUrl, `UPDATE invoices SET artifacts_status = 'ready' WHERE id = $1`, [id]);
  return { id, sha };
}

async function waitReady(exportId: string) {
  const start = Date.now();
  for (;;) {
    const r = await sql<{ status: string; storage_key: string | null; last_error: string | null }>(
      env.migratorUrl,
      'SELECT status, storage_key, last_error FROM exports WHERE id = $1',
      [exportId],
    );
    const row = r.rows[0];
    if (row?.status === 'ready' || row?.status === 'failed') return row;
    if (Date.now() - start > 20_000) throw new Error('timeout');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function startExport() {
  const runner = createRunner({
    db: workerDb,
    handlers: { export: createExportHandler({ storage }) },
    log: () => undefined,
    workerId: `export-${randomUUID().slice(0, 8)}`,
    concurrency: 1,
    pollMs: 50,
    leaseSeconds: 30,
    shutdownMs: 2000,
    retryBaseSeconds: 60,
  });
  runner.start();
  return runner;
}

describe('export job', () => {
  it('builds a GoBD ZIP whose manifest hashes match, includes cancelled invoices, and skips drafts', async () => {
    const tenant = await seedTenant('Export GmbH');
    const original = await readyInvoice(tenant.tenantId, 'RE-2026-0101');
    const correction = await readyInvoice(tenant.tenantId, 'RK-2026-0101', { type: '381' });
    await sql(
      env.migratorUrl,
      `UPDATE invoices SET status = 'cancelled', cancelled_by_invoice_id = $2 WHERE id = $1`,
      [original.id, correction.id],
    );
    await sql(
      env.migratorUrl,
      `INSERT INTO invoices (tenant_id, status, document_type, draft) VALUES ($1, 'in_review', '380', $2::jsonb)`,
      [tenant.tenantId, DRAFT],
    );

    const exportId = await app.withTenant(
      { tenantId: tenant.tenantId, userId: tenant.userId },
      (tx) => requestExport(tx, { kind: 'gobd', from: '2020-01-01', to: '2030-12-31' }),
    );
    const announced = async () =>
      (
        await sql<{ invoice_count: number }>(
          env.migratorUrl,
          'SELECT invoice_count FROM exports WHERE id = $1',
          [exportId],
        )
      ).rows[0]?.invoice_count;
    expect(await announced()).toBe(2);
    const runner = startExport();
    const row = await waitReady(exportId);
    await runner.stop();
    expect(row.status).toBe('ready');
    const members = await inspectZipFile(keyPath(root, row.storage_key ?? ''), EXPORT_ZIP_LIMITS);
    const names = members.map((m) => m.name);
    // Announced while waiting, and still true for the finished ZIP.
    expect(await announced()).toBe(2);
    expect(names.filter((n) => n.endsWith('.pdf'))).toHaveLength(2);
    expect(names).toContain('RE-2026-0101.pdf');
    expect(names).toContain('RK-2026-0101.pdf');
    expect(names).toContain('manifest.json');
    expect(names).toContain('audit-head.txt');
    const head =
      members
        .find((m) => m.name === 'audit-head.txt')
        ?.bytes.toString('utf8')
        .trim() ?? '';
    expect(head).toMatch(/^[0-9a-f]{64}$/);
    expect(head).not.toBe('0'.repeat(64));
    const manifest = JSON.parse(
      members.find((m) => m.name === 'manifest.json')?.bytes.toString('utf8') ?? '{}',
    ) as { files: Record<string, string> };
    for (const member of members) {
      if (member.name === 'manifest.json') continue;
      expect(manifest.files[member.name]).toBe(
        createHash('sha256').update(member.bytes).digest('hex'),
      );
    }
  });

  it('fails when an archived file no longer matches its stored hash', async () => {
    const tenant = await seedTenant('Export Hash GmbH');
    const ready = await readyInvoice(tenant.tenantId, 'RE-2026-0201');
    writeFileSync(keyPath(root, artifactKey(tenant.tenantId, ready.sha, 'pdf')), '%PDF-changed');
    const exportId = await app.withTenant(
      { tenantId: tenant.tenantId, userId: tenant.userId },
      (tx) => requestExport(tx, { kind: 'gobd', ids: [ready.id] }),
    );
    const runner = startExport();
    const row = await waitReady(exportId);
    await runner.stop();
    expect(row.status).toBe('failed');
    expect(row.last_error).toBe('artifact_hash_mismatch');
    const audit = await sql<{ action: string }>(
      env.migratorUrl,
      `SELECT action FROM audit_log WHERE target_id = $1 AND action = 'export.failed'`,
      [exportId],
    );
    expect(audit.rowCount).toBe(1);
  });
});
