import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createDb,
  dashboardStats,
  demoSandbox,
  getIncoming,
  hashToken,
  listCustomers,
  listIncoming,
  listInvoices,
  newToken,
  resolveSession,
  startDemo,
  verifyTenantAudit,
} from '@durchschlag/db';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import type { Member } from '../auth/context';
import type { IntakeDeps } from '../intake/service';
import { createLocalStorage } from '../intake/storage';
import { tenantSubject } from '../invoices/subject';
import { evaluate, formFromDemo } from '../review/model';
import { DEMO_COMPANY } from './company';
import { advanceDemoSeed } from './seed';

// The whole seed, as a visitor gets it: the real worker process (build apps/worker first), KoSIT, Mustang, Gotenberg.

declare module 'vitest' {
  export interface ProvidedContext {
    db: { migratorUrl: string; appUrl: string; workerUrl: string };
  }
}

const env = inject('db');
const db = createDb(env.appUrl, { max: 12 });
const root = mkdtempSync(join(tmpdir(), 'ds-seed-live-'));
const storage = createLocalStorage(root, () => '');
let worker: ChildProcess;

beforeAll(() => {
  process.env['FILE_URL_SECRET'] ??= 'test-only-secret-0123456789abcdef0123456789';
  worker = spawn(
    process.execPath,
    [fileURLToPath(new URL('../../../worker/dist/main.js', import.meta.url))],
    {
      env: {
        SystemRoot: process.env['SystemRoot'],
        PATH: process.env['PATH'],
        WORKER_DATABASE_URL: env.workerUrl,
        DURCHSCHLAG_STORAGE_DIR: root,
      } as unknown as NodeJS.ProcessEnv,
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  );
});
afterAll(async () => {
  worker.kill();
  await db.close();
});

it(
  'fills every screen, with accepted files, and nothing is left to do',
  { timeout: 200_000 },
  async () => {
    const secret = newToken();
    await db.withAnonymous((tx) =>
      startDemo(tx, {
        tokenHash: randomBytes(32),
        ipBucket: `d:${randomUUID()}`,
        sessionHash: hashToken(secret),
        previousHash: null,
        companyName: DEMO_COMPANY,
      }),
    );
    const info = await db.withAnonymous((tx) => resolveSession(tx, hashToken(secret), 3600));
    if (!info?.tenantId || !info.role) throw new Error('no session');
    const { tenantId, userId } = info;
    const member: Member = { ...info, secret, tenantId, role: info.role };
    const deps: IntakeDeps = {
      tenantId,
      storage,
      withTenant: (fn) => db.withTenant({ tenantId, userId }, fn),
    };

    const started = performance.now();
    let progress = await advanceDemoSeed(member, deps);
    while (progress.state !== 'ready') {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      progress = await advanceDemoSeed(member, deps);
    }
    console.log(`[services] seed: ${String(Math.round(performance.now() - started))} ms`);
    expect(progress).toEqual({ state: 'ready', done: 16, total: 16, incomplete: false });

    await deps.withTenant(async (tx) => {
      expect(await demoSandbox(tx)).toMatchObject({ seedState: 'ready', ownInvoices: 0 });
      expect((await listCustomers(tx, {})).rows).toHaveLength(3);
      const stats = await dashboardStats(tx);
      expect(stats).toMatchObject({ correctionCount: 1, inReview: 2 });
      expect(stats.finalizedGrossCents).toBeGreaterThan(0);
      const { rows } = await listInvoices(tx, {});
      expect(rows.map((r) => r.status).sort()).toEqual(
        ['cancelled', 'finalized', 'finalized', 'finalized', 'in_review', 'in_review'].sort(),
      );
      // The drafts: one is fine, one has the wrong printed total.
      const errors = [];
      for (const row of rows.filter((r) => r.status === 'in_review')) {
        const found = await tenantSubject(member, tx, row.id);
        if (!found) throw new Error('no subject');
        const { findings, problems } = evaluate(formFromDemo(found.subject), found.subject);
        expect(problems).toEqual([]);
        errors.push(findings.filter((f) => f.severity === 'error').map((f) => f.ruleId));
      }
      expect(errors.sort((a, b) => a.length - b.length)).toEqual([[], ['BR-CO-15', 'BR-CO-16']]);
      const incoming = await listIncoming(tx, {});
      expect(incoming.rows).toHaveLength(2);
      const newest = await getIncoming(tx, incoming.rows[0]?.id ?? '');
      expect(JSON.stringify(newest?.warnings)).toContain('bank_changed');
      expect((await verifyTenantAudit(tx)).ok).toBe(true);
    });
  },
);
