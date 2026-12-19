import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDb, getIntakeStatus, type Tx } from '@durchschlag/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { acceptUpload, type IntakeDeps, intakeView } from './service';
import { createLocalStorage, keyPath } from './storage';
import { buildZip, docxEntries, pdfBytes } from './test-support/files';

// The upload use case against a real PostgreSQL (throwaway database of packages/db's global setup): storage, the
// document row and the convert job, in the tenant of the request.

declare module 'vitest' {
  export interface ProvidedContext {
    db: { migratorUrl: string; appUrl: string; workerUrl: string };
  }
}

const env = inject('db');
const db = createDb(env.appUrl);
const root = mkdtempSync(join(tmpdir(), 'durchschlag-intake-db-'));
const tenantId = randomUUID();
const userId = randomUUID();

async function asMigrator<T extends pg.QueryResultRow>(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: env.migratorUrl });
  await client.connect();
  try {
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}

const deps: IntakeDeps = {
  tenantId,
  storage: createLocalStorage(root, () => '/x'),
  withTenant: <T>(fn: (tx: Tx) => Promise<T>) => db.withTenant({ tenantId, userId }, fn),
};

const body = (bytes: Buffer) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });

const count = async (table: 'documents' | 'jobs') =>
  Number(
    (
      await asMigrator<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`, [
        tenantId,
      ])
    ).rows[0]?.n,
  );

beforeAll(async () => {
  await asMigrator('INSERT INTO tenants (id, name) VALUES ($1, $2)', [
    tenantId,
    'Upload Test GmbH',
  ]);
  await asMigrator('INSERT INTO users (id, email) VALUES ($1, $2)', [
    userId,
    `${userId}@example.test`,
  ]);
  await asMigrator(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'member')`, [
    tenantId,
    userId,
  ]);
});
afterAll(async () => {
  await db.close();
  rmSync(root, { recursive: true, force: true });
});

describe('acceptUpload', () => {
  it('stores the DOCX, registers the document and enqueues one convert job', async () => {
    const bytes = buildZip(docxEntries());
    const r = await acceptUpload(deps, body(bytes), encodeURIComponent('Rechnung März.docx'));
    if (!r.ok) throw new Error(r.code);
    expect(r.duplicate).toBe(false);

    const doc = await asMigrator<{ storage_key: string; mime: string; display_name: string }>(
      'SELECT storage_key, mime, display_name FROM documents WHERE id = $1',
      [r.documentId],
    );
    expect(doc.rows[0]?.mime).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(doc.rows[0]?.display_name).toBe('Rechnung März.docx');
    expect(existsSync(keyPath(root, doc.rows[0]?.storage_key ?? ''))).toBe(true);

    const job = await asMigrator<{ type: string; payload: unknown; max_attempts: number }>(
      'SELECT type, payload, max_attempts FROM jobs WHERE id = $1',
      [r.jobId],
    );
    expect(job.rows[0]).toEqual({
      type: 'convert',
      payload: { documentId: r.documentId },
      max_attempts: 3,
    });

    const status = await deps.withTenant((tx) => getIntakeStatus(tx, r.documentId));
    expect(status && intakeView(status)).toEqual({ stage: 'checked' });
  });

  it('duplicate upload: the same bytes are the same document and the same job', async () => {
    const bytes = pdfBytes({ extra: '/Lang (de-DE)' });
    const first = await acceptUpload(deps, body(bytes), 'a.pdf');
    const docs = await count('documents');
    const jobs = await count('jobs');
    const second = await acceptUpload(deps, body(bytes), 'b.pdf');
    if (!first.ok || !second.ok) throw new Error('rejected');
    expect(second.documentId).toBe(first.documentId);
    expect(second.jobId).toBe(first.jobId);
    expect(second.duplicate).toBe(true);
    expect(second.uploadedAt).toEqual(expect.any(String));
    expect(await count('documents')).toBe(docs);
    expect(await count('jobs')).toBe(jobs);
  });

  it('a rejected file leaves no document, no job and no stored file', async () => {
    const docs = await count('documents');
    const stored = readdirSync(join(root, tenantId)).length;
    const bomb = buildZip(
      docxEntries({ extra: [{ name: 'word/media/x.bin', data: Buffer.alloc(20 * 1024 * 1024) }] }),
    );
    expect(await acceptUpload(deps, body(bomb), 'bomb.docx')).toEqual({
      ok: false,
      code: 'zip_bomb',
    });
    expect(await count('documents')).toBe(docs);
    expect(readdirSync(join(root, tenantId))).toHaveLength(stored);
  });
});
