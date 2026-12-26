import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDb, type Tx } from '@durchschlag/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import type { IntakeDeps } from '../intake/service';
import { createLocalStorage, keyPath } from '../intake/storage';
import { pdfBytes } from '../intake/test-support/files';
import { acceptIncoming } from './upload';

// Intake of a received file against a real PostgreSQL: what is stored, and what the same file does a second time.

declare module 'vitest' {
  export interface ProvidedContext {
    db: { migratorUrl: string; appUrl: string; workerUrl: string };
  }
}

const env = inject('db');
const db = createDb(env.appUrl);
const root = mkdtempSync(join(tmpdir(), 'durchschlag-incoming-'));
const tenantId = randomUUID();
const userId = randomUUID();

async function sql<T extends pg.QueryResultRow>(text: string, values: unknown[] = []) {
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

const rows = async (table: 'documents' | 'incoming_files') =>
  (await sql(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [tenantId])).rowCount;

beforeAll(async () => {
  await sql(`INSERT INTO tenants (id, name) VALUES ($1, 'Eingang GmbH')`, [tenantId]);
  await sql(`INSERT INTO users (id, email) VALUES ($1, $2)`, [userId, `${userId}@example.test`]);
  await sql(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`, [
    tenantId,
    userId,
  ]);
});
afterAll(async () => {
  await db.close();
  rmSync(root, { recursive: true, force: true });
});

describe('receiving a file', () => {
  it('keeps the bytes exactly and records the same file only once', async () => {
    // A BOM, CRLF and a Latin-1 byte: nothing may normalize them.
    const file = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('<?xml version="1.0"?>\r\n<a>'),
      Buffer.from([0xfc]),
      Buffer.from('</a>\r\n'),
    ]);
    const first = await acceptIncoming(deps, body(file), 'Rechnung%20M%C3%BCller.xml');
    expect(first).toMatchObject({ ok: true, duplicate: false });
    const sha = createHash('sha256').update(file).digest('hex');
    expect(readFileSync(keyPath(root, `${tenantId}/${sha}`)).equals(file)).toBe(true);
    const again = await acceptIncoming(deps, body(file), 'anders.xml');
    expect(again).toMatchObject({ ok: true, duplicate: true });
    if (first.ok && again.ok) {
      expect(again.documentId).toBe(first.documentId);
      expect(again.receivedAt).toMatch(/^\d{4}-/);
    }
    expect(await rows('incoming_files')).toBe(1);
  });

  it('refuses before anything is stored: empty, too large, another type, an encrypted PDF', async () => {
    const before = await rows('documents');
    const code = async (bytes: Buffer) => {
      const result = await acceptIncoming(deps, body(bytes), 'x');
      return result.ok ? 'accepted' : result.code;
    };
    expect(await code(Buffer.alloc(0))).toBe('file_empty');
    expect(await code(Buffer.alloc(10 * 1024 * 1024 + 1, 0x3c))).toBe('file_too_large');
    expect(await code(Buffer.alloc(5 * 1024 * 1024 + 1, 0x3c))).toBe('file_too_large');
    expect(await code(Buffer.from('PK\u0003\u0004zip'))).toBe('type_not_allowed');
    expect(await code(Buffer.from('{"a":1}'))).toBe('type_not_allowed');
    expect(
      await code(Buffer.from('%PDF-1.7\ntrailer << /Encr#79pt 1 0 R >>\n%%EOF\n', 'latin1')),
    ).toBe('pdf_encrypted');
    expect(await code(Buffer.from('%PDF-1.7\nhalf', 'latin1'))).toBe('pdf_malformed');
    expect(await rows('documents')).toBe(before);
    expect(await code(pdfBytes())).toBe('accepted');
  });
});
