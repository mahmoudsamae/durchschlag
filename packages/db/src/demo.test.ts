import { randomBytes, randomUUID } from 'node:crypto';

import { DEMO_LIMITS } from '@durchschlag/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createInvite, createTenant, resolveSession, switchSession } from './auth.js';
import { linkStripeCustomer } from './billing.js';
import { createDb } from './db.js';
import {
  demoSandbox,
  endDemo,
  finishDemoSeed,
  releaseDemoUpload,
  startDemo,
  type StartDemoResult,
  takeDemoSlot,
  takeSeedSlot,
} from './demo.js';
import { createMailDb } from './outbox.js';
import { createWorkerDb, enqueueJob } from './queue.js';
import { ask, harness, IDLE, signInAs, uniqueEmail } from './test-support/auth.js';
import {
  fillTenant,
  REFUSED_FOR_DEMO,
  snapshot,
  tenantTables,
  withClient,
} from './test-support/fill.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

// Demo sandboxes (migration 0021, ADR-0006) against a real PostgreSQL: atomic limits, isolation, the claim order of
// the queue, and the one deletion that is allowed to touch finalized invoices and the audit log.
const env = inject('db');
const db = createDb(env.appUrl, { max: 20 });
const worker = createWorkerDb(env.workerUrl);
const mail = createMailDb(env.workerUrl);
const h = harness(env);
let w: World;

const sql = <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
  asRole<T>(env.migratorUrl, text, values).then((r) => r.rows);
const live = async () => (await sql<{ live: number }>('SELECT live FROM demo_capacity'))[0]?.live;
const bucket = () => `d:${randomUUID()}`;

interface Started {
  result: StartDemoResult;
  session: Buffer;
}
async function start(over: Partial<Parameters<typeof startDemo>[1]> = {}): Promise<Started> {
  const session = over.sessionHash ?? randomBytes(32);
  const result = await db.withAnonymous((tx) =>
    startDemo(tx, {
      tokenHash: randomBytes(32),
      ipBucket: bucket(),
      sessionHash: session,
      previousHash: null,
      companyName: 'Bäckerei Muster GmbH',
      maxLive: 100_000,
      ...over,
    }),
  );
  return { result, session };
}
const resolve = (session: Buffer) => db.withAnonymous((tx) => resolveSession(tx, session, IDLE));

interface Sandbox {
  session: Buffer;
  tenantId: string;
  userId: string;
}
async function sandbox(): Promise<Sandbox> {
  const { result, session } = await start();
  if (result !== 'started') throw new Error(result);
  const info = await resolve(session);
  if (!info?.tenantId) throw new Error('no session');
  return { session, tenantId: info.tenantId, userId: info.userId };
}
const inside = <T>(s: Sandbox, fn: Parameters<typeof db.withTenant<T>>[1]) =>
  db.withTenant({ tenantId: s.tenantId, userId: s.userId }, fn);
const expire = (s: Sandbox) =>
  sql(`UPDATE demo_sandboxes SET expires_at = now() - interval '1 hour' WHERE tenant_id = $1`, [
    s.tenantId,
  ]);
/** Claims and deletes everything that has expired, so the tests do not see each other's sandboxes. */
async function purgeAll() {
  for (;;) {
    const id = await worker.claimExpiredDemo('sweeper', 60, 0);
    if (!id) return;
    await worker.purgeDemoSandbox(id, 'sweeper');
  }
}

/** A real company whose finalized rows this file has to remove again. */
const filled: string[] = [];
async function filledWorld(): Promise<World> {
  const world = await seedWorld(env.migratorUrl);
  filled.push(world.tenantA);
  return world;
}
/**
 * Finalized rows cannot be deleted, and the other test files of this throwaway database delete all documents. Only
 * the owner of the tables can lift the guards, which no runtime role is (same as in incoming.test.ts).
 */
async function dropFilled() {
  const guarded = [
    'invoices',
    'invoice_artifacts',
    'invoice_validations',
    'incoming_invoices',
    'incoming_validations',
  ];
  const triggers = (state: string) =>
    guarded.map((t) => `ALTER TABLE ${t} ${state} TRIGGER USER;`).join(' ');
  await sql(triggers('DISABLE'));
  await sql('DELETE FROM tenants WHERE id = ANY($1)', [filled]);
  await sql(triggers('ENABLE'));
}

beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await sql(
    'UPDATE demo_sandboxes SET expires_at = LEAST(expires_at, now()), purge_worker = NULL, purge_until = NULL',
  );
  await sql(`DELETE FROM jobs`);
  await purgeAll();
  await dropFilled();
  await Promise.all([db.close(), worker.close(), mail.close(), h.close()]);
});

describe('starting a sandbox', () => {
  it('creates a tenant with one owner and a demo session that ends with it', async () => {
    const s = await sandbox();
    const info = await resolve(s.session);
    expect(info).toMatchObject({ kind: 'demo', role: 'owner', tenantId: s.tenantId });
    const box = await inside(s, demoSandbox);
    expect(box).toMatchObject({
      seedState: 'waiting',
      ownInvoices: 0,
      uploadsUsed: 0,
      exportsUsed: 0,
    });
    expect(info?.expiresAt).toEqual(box?.expiresAt);
    const hours = ((box?.expiresAt.getTime() ?? 0) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
  });

  it('has no idle limit, but the absolute end holds', async () => {
    const s = await sandbox();
    await sql(`UPDATE sessions SET last_seen_at = now() - interval '20 hours' WHERE id_hash = $1`, [
      s.session,
    ]);
    await mail.purgeExpired(IDLE);
    expect(await resolve(s.session)).not.toBeNull();
    await sql(`UPDATE sessions SET expires_at = now() WHERE id_hash = $1`, [s.session]);
    expect(await resolve(s.session)).toBeNull();
  });

  it('a token opens one sandbox, also when it arrives many times at once', async () => {
    const tokenHash = randomBytes(32);
    const results = await Promise.all(Array.from({ length: 20 }, () => start({ tokenHash })));
    expect(results.filter((r) => r.result === 'started')).toHaveLength(1);
    expect(results.filter((r) => r.result === 'token_used')).toHaveLength(19);
  });

  it('one address gets exactly 3 per hour under concurrency', async () => {
    const ipBucket = bucket();
    const results = await Promise.all(Array.from({ length: 30 }, () => start({ ipBucket })));
    expect(results.filter((r) => r.result === 'started')).toHaveLength(DEMO_LIMITS.startsPerClient);
    expect(results.filter((r) => r.result === 'ip_limited')).toHaveLength(27);
  });

  it('stops exactly at the cap under concurrency, and the counter equals the number of sandboxes', async () => {
    const before = (await live()) ?? 0;
    const results = await Promise.all(
      Array.from({ length: 40 }, () => start({ maxLive: before + 7 })),
    );
    expect(results.filter((r) => r.result === 'started')).toHaveLength(7);
    expect(results.filter((r) => r.result === 'busy')).toHaveLength(33);
    const rows = await sql<{ n: number }>('SELECT count(*)::int AS n FROM demo_sandboxes');
    expect(await live()).toBe(before + 7);
    expect(rows[0]?.n).toBe(before + 7);
  });

  it('"busy" does not use up the visitor’s attempts', async () => {
    const ipBucket = bucket();
    for (let i = 0; i < 5; i += 1)
      expect((await start({ ipBucket, maxLive: 0 })).result).toBe('busy');
    expect((await start({ ipBucket })).result).toBe('started');
  });

  it('"Neu starten" ends the old sandbox only when the new one exists', async () => {
    const old = await sandbox();
    expect((await start({ previousHash: old.session, maxLive: 0 })).result).toBe('busy');
    expect(await resolve(old.session)).not.toBeNull();
    expect((await start({ previousHash: old.session })).result).toBe('started');
    expect(await resolve(old.session)).toBeNull();
    const [row] = await sql<{ over: boolean }>(
      'SELECT expires_at <= now() AS over FROM demo_sandboxes WHERE tenant_id = $1',
      [old.tenantId],
    );
    expect(row?.over).toBe(true);
  });

  it('the session of a real account is not touched by a start or by endDemo', async () => {
    const { session } = await signInAs(h, uniqueEmail());
    const { hashToken } = await import('./tokens.js');
    const hash = hashToken(session);
    expect((await start({ previousHash: hash })).result).toBe('started');
    expect(await db.withAnonymous((tx) => endDemo(tx, hash))).toBe(false);
    expect(await resolve(hash)).toMatchObject({ kind: 'user' });
  });

  it('the hash of an address is gone when its hour is over', async () => {
    const ipBucket = bucket();
    await start({ ipBucket });
    await sql(
      `UPDATE rate_limits SET window_start = window_start - interval '1 hour' WHERE bucket = $1`,
      [ipBucket],
    );
    await mail.purgeExpired(IDLE);
    expect(await sql('SELECT 1 AS x FROM rate_limits WHERE bucket = $1', [ipBucket])).toEqual([]);
  });
});

describe('a sandbox stays alone', () => {
  it('a real tenant can never become a demo, and a demo is never extended', async () => {
    expect(
      await sqlState(
        sql(`INSERT INTO demo_sandboxes (tenant_id, user_id, expires_at) VALUES ($1, $2, now())`, [
          w.tenantA,
          w.ownerA,
        ]),
      ),
    ).toBe('55000');
    const s = await sandbox();
    for (const change of [
      `expires_at = expires_at + interval '1 second'`,
      `tenant_id = '${w.tenantA}'`,
      `user_id = '${w.ownerA}'`,
    ])
      expect(
        await sqlState(
          sql(`UPDATE demo_sandboxes SET ${change} WHERE tenant_id = $1`, [s.tenantId]),
        ),
        change,
      ).toBe('55000');
  });

  it('a demo user cannot create, join or switch to a company, nor can a real user join a sandbox', async () => {
    const s = await sandbox();
    const other = await sandbox();
    expect(
      await sqlState(
        db.withUser(s.userId, (tx) =>
          createTenant(tx, {
            name: 'Neu',
            oldHash: s.session,
            newHash: randomBytes(32),
            idleSeconds: IDLE,
          }),
        ),
      ),
    ).toBe('42501');
    for (const [tenant, user] of [
      [w.tenantA, s.userId],
      [other.tenantId, s.userId],
      [s.tenantId, w.ownerA],
    ])
      expect(
        await sqlState(
          sql(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`, [
            tenant,
            user,
          ]),
        ),
      ).toBe('42501');
    for (const tenantId of [w.tenantA, other.tenantId]) {
      const moved = await db
        .withUser(s.userId, (tx) =>
          switchSession(tx, {
            oldHash: s.session,
            newHash: randomBytes(32),
            tenantId,
            idleSeconds: IDLE,
          }),
        )
        .catch(() => false);
      expect(moved).toBe(false);
    }
    expect(await resolve(s.session)).toMatchObject({ tenantId: s.tenantId });
  });

  it('even the owner of the tables cannot point a demo session at another tenant, extend it, or relabel it', async () => {
    const s = await sandbox();
    for (const change of [
      `tenant_id = '${w.tenantA}'`,
      `expires_at = expires_at + interval '1 minute'`,
      `kind = 'user'`,
    ])
      expect(
        await sqlState(sql(`UPDATE sessions SET ${change} WHERE id_hash = $1`, [s.session])),
        change,
      ).toBe('42501');
  });

  it('sends no invitation and no mail, and gets no Stripe customer', async () => {
    const s = await sandbox();
    expect(
      await sqlState(
        inside(s, (tx) =>
          createInvite(tx, { email: 'x@example.test', role: 'member', advisorExpiresAt: null }),
        ),
      ),
    ).toBe('42501');
    expect(await sqlState(inside(s, (tx) => linkStripeCustomer(tx, 'cus_demo')))).toBe('42501');
    const address = `demo-${s.userId}@sandbox.invalid`;
    expect(await ask(h, address)).toBe('queued');
    expect(await sql('SELECT 1 AS x FROM email_outbox WHERE email = $1', [address])).toEqual([]);
  });

  it('sees nothing of another tenant and cannot take its limits', async () => {
    const s = await sandbox();
    const stolen = db.withTenant({ tenantId: w.tenantA, userId: s.userId }, async (tx) => ({
      invoices: (await tx.query('SELECT 1 FROM invoices')).rowCount,
      box: await demoSandbox(tx),
    }));
    expect(await stolen).toEqual({ invoices: 0, box: null });
    const other = await sandbox();
    const peek = db.withTenant({ tenantId: other.tenantId, userId: s.userId }, demoSandbox);
    expect(await peek).toBeNull();
    expect(
      await sqlState(
        db.withTenant({ tenantId: other.tenantId, userId: s.userId }, (tx) =>
          takeDemoSlot(tx, 'upload'),
        ),
      ),
    ).toBe('42501');
  });
});

describe('limits inside a sandbox', () => {
  it('gives out exactly 10 uploads under concurrency, and a refused file gives its slot back', async () => {
    const s = await sandbox();
    const taken = await Promise.all(
      Array.from({ length: 25 }, () => inside(s, (tx) => takeDemoSlot(tx, 'upload'))),
    );
    expect(taken.filter(Boolean)).toHaveLength(DEMO_LIMITS.uploads);
    await inside(s, releaseDemoUpload);
    expect(await inside(s, (tx) => takeDemoSlot(tx, 'upload'))).toBe(true);
    expect(await inside(s, (tx) => takeDemoSlot(tx, 'upload'))).toBe(false);
  });

  it('a real company has no such limit', async () => {
    for (let i = 0; i < DEMO_LIMITS.uploads + 5; i += 1)
      expect(
        await db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, (tx) =>
          takeDemoSlot(tx, 'upload'),
        ),
      ).toBe(true);
    expect(await db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, demoSandbox)).toBeNull();
  });
});

describe('seed slots', () => {
  it('at most 5 sandboxes seed at once; the others wait, oldest first; a crashed seed frees its slot', async () => {
    await sql(`UPDATE demo_sandboxes SET seed_state = 'ready', seed_until = NULL`);
    const boxes: Sandbox[] = [];
    for (let i = 0; i < 12; i += 1) boxes.push(await sandbox());
    const slot = (s: Sandbox) => inside(s, (tx) => takeSeedSlot(tx, 30));
    const states = await Promise.all(boxes.map(slot));
    expect(states.filter((x) => x === 'seeding')).toHaveLength(DEMO_LIMITS.maxSeeding);
    expect(states.filter((x) => x === 'waiting')).toHaveLength(7);

    const seeding = boxes.filter((_, i) => states[i] === 'seeding');
    const waiting = boxes.filter((_, i) => states[i] === 'waiting');
    const [done, crashed] = seeding;
    const [first, second, third] = waiting;
    if (!done || !crashed || !first || !second || !third) throw new Error('unreachable');
    // A renewal keeps the slot.
    expect(await slot(done)).toBe('seeding');
    await inside(done, (tx) => finishDemoSeed(tx, { invoices: 3, incomplete: false }));
    expect(await slot(done)).toBe('ready');
    // The free slot goes to whoever waited longest, not to whoever asks first.
    expect(await slot(second)).toBe('waiting');
    expect(await slot(first)).toBe('seeding');
    expect(await slot(second)).toBe('waiting');
    await sql(
      `UPDATE demo_sandboxes SET seed_until = now() - interval '1 second' WHERE tenant_id = $1`,
      [crashed.tenantId],
    );
    // The visitor of the second one left: they do not hold up the third.
    await sql(
      `UPDATE demo_sandboxes SET seed_seen_at = now() - interval '1 minute' WHERE tenant_id IN ($1, $2)`,
      [second.tenantId, crashed.tenantId],
    );
    expect(await slot(third)).toBe('seeding');
    expect(
      await db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, (tx) => takeSeedSlot(tx, 30)),
    ).toBe('none');
  });
});

describe('claim order', () => {
  it('a job of a real company runs before every waiting job of a sandbox', async () => {
    await sql('DELETE FROM jobs');
    const s = await sandbox();
    for (let i = 0; i < 20; i += 1)
      await inside(s, (tx) => enqueueJob(tx, { type: 'noop', dedupeKey: `demo-${String(i)}` }));
    await db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, (tx) =>
      enqueueJob(tx, { type: 'noop', dedupeKey: 'real' }),
    );
    // One at a time: a batch holds the right jobs, but the order of the rows inside it means nothing.
    const order: (string | undefined)[] = [];
    for (let i = 0; i < 3; i += 1)
      order.push((await worker.claimJobs('order', 1, 60))[0]?.tenantId);
    expect(order).toEqual([w.tenantA, s.tenantId, s.tenantId]);
    await sql('DELETE FROM jobs');
  });

  it('the app role cannot choose the priority', async () => {
    const state = await sqlState(
      db.withTenant({ tenantId: w.tenantA, userId: w.ownerA }, (tx) =>
        tx.query(
          `INSERT INTO jobs (tenant_id, type, dedupe_key, priority) VALUES ($1, 'noop', 'p', -5)`,
          [w.tenantA],
        ),
      ),
    );
    expect(state).toBe('42501');
  });
});

describe('deleting a sandbox', () => {
  const purge = (tenantId: string, workerId = 'purger') =>
    sqlState(worker.purgeDemoSandbox(tenantId, workerId));

  it('removes every row of the expired one and changes nothing of a live one, a real one or the users', async () => {
    await sql(`UPDATE demo_sandboxes SET expires_at = LEAST(expires_at, now())`);
    await sql('DELETE FROM jobs');
    await purgeAll();
    const gone = await sandbox();
    const alive = await sandbox();
    const real = await filledWorld();
    await withClient(env.migratorUrl, async (c) => {
      for (const t of [gone.tenantId, alive.tenantId, real.tenantA]) await fillTenant(c, t);
      const full = await snapshot(c, gone.tenantId);
      const empty = Object.keys(full).filter((t) => full[t]?.rows === 0);
      // Every tenant table held at least one row, so "nothing left" below means something.
      expect(empty.sort()).toEqual([...REFUSED_FOR_DEMO].sort());
      const before = [await snapshot(c, alive.tenantId), await snapshot(c, real.tenantA)];
      const count = await live();

      await expire(gone);
      expect(await worker.claimExpiredDemo('purger', 60, 0)).toBe(gone.tenantId);
      expect(await resolve(gone.session)).toBeNull();
      await worker.purgeDemoSandbox(gone.tenantId, 'purger');

      const after = await snapshot(c, gone.tenantId);
      expect(Object.entries(after).filter(([, v]) => v.rows > 0)).toEqual([]);
      expect(await sql('SELECT 1 AS x FROM users WHERE id = $1', [gone.userId])).toEqual([]);
      expect([await snapshot(c, alive.tenantId), await snapshot(c, real.tenantA)]).toEqual(before);
      expect(await live()).toBe((count ?? 0) - 1);
      expect(await tenantTables(c)).toContain('audit_log');
    });
    // Idempotent: nothing more to claim, and a second deletion is refused without an effect.
    expect(await worker.claimExpiredDemo('purger', 60, 0)).toBeNull();
    expect(await purge(gone.tenantId)).toBe('55000');
    expect((await resolve(alive.session))?.tenantId).toBe(alive.tenantId);
  });

  it('the app role may neither claim nor delete', async () => {
    const s = await sandbox();
    await expire(s);
    for (const call of [
      `SELECT app.purge_demo_sandbox('${s.tenantId}', 'x')`,
      `SELECT app.claim_expired_demo('x', 60, 0)`,
    ]) {
      expect(await sqlState(inside(s, (tx) => tx.query(call))), call).toBe('42501');
      expect(await sqlState(db.withAnonymous((tx) => tx.query(call))), call).toBe('42501');
    }
    const grants = await sql<{ role: string }>(
      `SELECT r.rolname AS role FROM pg_roles r
        WHERE r.rolname LIKE 'durchschlag%' AND r.rolname <> 'durchschlag_migrator'
          AND has_function_privilege(r.oid, 'app.purge_demo_sandbox(uuid, text)', 'EXECUTE')`,
    );
    expect(grants).toEqual([{ role: 'durchschlag_worker' }]);
    await purgeAll();
  });

  it('refuses a real tenant, a live sandbox, an unclaimed one, another worker’s, and a claim that ran out', async () => {
    expect(await purge(w.tenantA)).toBe('55000');
    expect(await purge(randomUUID())).toBe('55000');
    const s = await sandbox();
    expect(await purge(s.tenantId)).toBe('55000');
    // Live, but with a claim forced onto the row.
    await sql(
      `UPDATE demo_sandboxes SET purge_worker = 'purger', purge_until = now() + interval '1 minute' WHERE tenant_id = $1`,
      [s.tenantId],
    );
    expect(await purge(s.tenantId)).toBe('55000');
    await sql(
      `UPDATE demo_sandboxes SET purge_worker = NULL, purge_until = NULL WHERE tenant_id = $1`,
      [s.tenantId],
    );
    await expire(s);
    expect(await purge(s.tenantId)).toBe('55000');
    expect(await worker.claimExpiredDemo('somebody else', 60, 0)).toBe(s.tenantId);
    expect(await purge(s.tenantId)).toBe('55000');
    await sql(`UPDATE demo_sandboxes SET purge_until = now() WHERE tenant_id = $1`, [s.tenantId]);
    expect(await purge(s.tenantId, 'somebody else')).toBe('55000');
    expect(await sql('SELECT 1 AS x FROM tenants WHERE id = $1', [s.tenantId])).toHaveLength(1);
    // The next worker takes over after a crash.
    expect(await worker.claimExpiredDemo('purger', 60, 0)).toBe(s.tenantId);
    expect(await purge(s.tenantId)).toBe('no error');
  });

  it('finalized rows and the audit log of a real tenant and of a live sandbox stay undeletable, also for the owner', async () => {
    const real = await filledWorld();
    const s = await sandbox();
    const expired = await sandbox();
    await withClient(env.migratorUrl, async (c) => {
      for (const t of [real.tenantA, s.tenantId, expired.tenantId]) await fillTenant(c, t);
      await expire(expired);
      for (const t of [real.tenantA, s.tenantId, expired.tenantId])
        for (const table of [
          'audit_log',
          'invoice_artifacts',
          'invoice_validations',
          'incoming_validations',
          'incoming_invoices',
          'invoices',
        ]) {
          const where = table === 'invoices' ? ` AND status = 'finalized'` : '';
          expect(
            await sqlState(c.query(`DELETE FROM ${table} WHERE tenant_id = $1${where}`, [t])),
            table,
          ).toBe('55000');
        }
      // Claimed for deletion: DELETE is open, a change is not.
      await sql('DELETE FROM jobs');
      expect(await worker.claimExpiredDemo('purger', 60, 0)).toBe(expired.tenantId);
      for (const change of [
        `UPDATE audit_log SET at_ms = at_ms + 1 WHERE tenant_id = $1`,
        `UPDATE invoices SET draft = '{}' WHERE tenant_id = $1 AND status = 'finalized'`,
        `UPDATE invoice_artifacts SET size_bytes = 2 WHERE tenant_id = $1`,
      ])
        expect(await sqlState(c.query(change, [expired.tenantId])), change).toBe('55000');
      expect(await sqlState(c.query('TRUNCATE audit_log'))).toBe('55000');
    });
    expect(await purge(expired.tenantId)).toBe('no error');
  });

  it('waits for a running job and for the grace period', async () => {
    await sql('DELETE FROM jobs');
    const s = await sandbox();
    await inside(s, (tx) => enqueueJob(tx, { type: 'noop', dedupeKey: 'runs' }));
    const [job] = await worker.claimJobs('busy', 1, 60);
    if (!job) throw new Error('no job');
    await expire(s);
    expect(await worker.claimExpiredDemo('purger', 60, 0)).toBeNull();
    await worker.completeJob({ jobId: job.jobId, workerId: 'busy', attempt: job.attempt });
    expect(await worker.claimExpiredDemo('purger', 60, 2 * 3600)).toBeNull();
    expect(await worker.claimExpiredDemo('purger', 60, 0)).toBe(s.tenantId);
    // Two workers never hold the same sandbox.
    expect(await worker.claimExpiredDemo('second', 60, 0)).toBeNull();
    await worker.purgeDemoSandbox(s.tenantId, 'purger');
  });
});
