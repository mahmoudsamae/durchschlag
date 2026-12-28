import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { saveMasterData, withdrawInvite, createInvite, pendingInvites } from './auth.js';
import { createDb, type Tx } from './db.js';
import { setRangePrefix } from './finalize.js';
import {
  finishTour,
  markOnboarding,
  onboardingState,
  tourDone,
  tourExamples,
} from './onboarding.js';
import { DEMO_MASTER_DATA } from './seed-demo.js';
import { frozenColumns, insertAs } from './test-support/invoices.js';
import { asRole, seedWorld, sqlState, type World } from './test-support/seed.js';

// Guided tour and onboarding checklist (migration 0022) against a real PostgreSQL.
const env = inject('db');
const db = createDb(env.appUrl);
let w: World;
beforeAll(async () => {
  w = await seedWorld(env.migratorUrl);
});
afterAll(async () => {
  await db.close();
});

/** A company with nothing in it, its owner and one more member. */
async function emptyCompany(second = false) {
  const tenantId = randomUUID();
  const owner = randomUUID();
  const member = randomUUID();
  await asRole(env.migratorUrl, 'INSERT INTO tenants (id, name) VALUES ($1, $2)', [
    tenantId,
    'Neu',
  ]);
  await asRole(
    env.migratorUrl,
    `INSERT INTO users (id, email) SELECT u, u || '@example.test' FROM unnest($1::uuid[]) u`,
    [[owner, member]],
  );
  await asRole(
    env.migratorUrl,
    `INSERT INTO memberships (tenant_id, user_id, role)
     SELECT $1, * FROM unnest($2::uuid[], $3::text[])`,
    [tenantId, second ? [owner, member] : [owner], second ? ['owner', 'member'] : ['owner']],
  );
  const as = <T>(userId: string, fn: (tx: Tx) => Promise<T>) =>
    db.withTenant({ tenantId, userId }, fn);
  return { tenantId, owner, member, as };
}

describe('the tour', () => {
  it('is new for a new user, and done for that user only once it is finished', async () => {
    const c = await emptyCompany(true);
    expect(await c.as(c.owner, tourDone)).toBe(false);
    await c.as(c.owner, finishTour);
    await c.as(c.owner, finishTour);
    expect(await c.as(c.owner, tourDone)).toBe(true);
    expect(await c.as(c.member, tourDone)).toBe(false);
    // It belongs to the person: another company of the same user does not show it again.
    expect(await db.withUser(c.owner, tourDone)).toBe(true);
  });

  it('never starts for nobody', async () => {
    expect(await db.withAnonymous(tourDone)).toBe(true);
  });

  it('points at documents of the current company only', async () => {
    const c = await emptyCompany();
    expect(await c.as(c.owner, tourExamples)).toEqual({
      reviewId: null,
      finalizedId: null,
      incomingId: null,
    });
    const id = await insertAs(
      env.migratorUrl,
      c.tenantId,
      frozenColumns('finalized', 'RE-2026-0001'),
    );
    expect((await c.as(c.owner, tourExamples)).finalizedId).toBe(id);
    const other = await db.withTenant({ tenantId: w.tenantB, userId: w.ownerB }, tourExamples);
    expect(other.finalizedId).toBeNull();
  });
});

describe('the checklist', () => {
  it('starts empty and ticks each item from the data', async () => {
    const c = await emptyCompany();
    const state = () => c.as(c.owner, onboardingState);
    const none = {
      masterData: false,
      numbers: false,
      customer: false,
      finalized: false,
      team: false,
      dismissed: false,
    };
    expect(await state()).toEqual(none);
    await c.as(c.owner, (tx) => saveMasterData(tx, DEMO_MASTER_DATA));
    expect(await state()).toEqual({ ...none, masterData: true });
    await c.as(c.owner, (tx) => markOnboarding(tx, 'numbers_confirmed'));
    await c.as(c.owner, (tx) => markOnboarding(tx, 'numbers_confirmed'));
    expect(await state()).toEqual({ ...none, masterData: true, numbers: true });
    await asRole(env.migratorUrl, 'INSERT INTO customers (tenant_id, name) VALUES ($1, $2)', [
      c.tenantId,
      'Kunde GmbH',
    ]);
    await insertAs(env.migratorUrl, c.tenantId, {
      ...frozenColumns('finalized', 'RK-2026-0001'),
      document_type: '381',
    });
    expect(await state()).toMatchObject({ customer: true, finalized: false });
    await insertAs(env.migratorUrl, c.tenantId, frozenColumns('finalized', 'RE-2026-0001'));
    expect(await state()).toMatchObject({ finalized: true, team: false });
  });

  it('counts a changed prefix as checked', async () => {
    const c = await emptyCompany();
    expect(await c.as(c.owner, (tx) => setRangePrefix(tx, '380', 2030, 'ABC'))).toBe('ok');
    expect((await c.as(c.owner, onboardingState)).numbers).toBe(true);
  });

  it('counts an open invitation, and no longer when it is withdrawn', async () => {
    const c = await emptyCompany();
    await c.as(c.owner, (tx) =>
      createInvite(tx, { email: 'neu@example.test', role: 'member', advisorExpiresAt: null }),
    );
    expect((await c.as(c.owner, onboardingState)).team).toBe(true);
    await c.as(c.owner, async (tx) => {
      for (const invite of await pendingInvites(tx)) await withdrawInvite(tx, invite.id);
    });
    expect((await c.as(c.owner, onboardingState)).team).toBe(false);
  });

  it('is dismissed per person', async () => {
    const c = await emptyCompany(true);
    await c.as(c.member, (tx) => markOnboarding(tx, 'dismissed'));
    expect(await c.as(c.member, onboardingState)).toMatchObject({ dismissed: true, team: true });
    expect(await c.as(c.owner, onboardingState)).toMatchObject({ dismissed: false, team: true });
  });

  it('refuses a confirmation by a member, a mark for somebody else and for another company', async () => {
    const c = await emptyCompany(true);
    expect(await sqlState(c.as(c.member, (tx) => markOnboarding(tx, 'numbers_confirmed')))).toBe(
      '42501',
    );
    const insert = (tenantId: string, userId: string) =>
      sqlState(
        c.as(c.owner, (tx) =>
          tx.query(
            `INSERT INTO onboarding_marks (tenant_id, user_id, kind) VALUES ($1, $2, 'dismissed')`,
            [tenantId, userId],
          ),
        ),
      );
    expect(await insert(c.tenantId, c.member)).toBe('42501');
    expect(await insert(w.tenantA, c.owner)).toBe('42501');
  });
});

describe('people from before the migration', () => {
  it('are not greeted: the migration marks them, new rows start without a mark', async () => {
    const r = await asRole<{ d: string | null }>(
      env.migratorUrl,
      `SELECT column_default AS d FROM information_schema.columns
        WHERE table_name = 'users' AND column_name = 'tour_done_at'`,
    );
    expect(r.rows).toEqual([{ d: null }]);
  });
});
