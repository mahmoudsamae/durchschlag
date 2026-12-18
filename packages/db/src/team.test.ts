import { randomUUID } from 'node:crypto';

import { ACTION_LEVEL, ACTIONS, can } from '@durchschlag/core';
import { afterAll, describe, expect, inject, it } from 'vitest';

import {
  changeRole,
  createInvite,
  createTenant,
  getMasterData,
  InvalidMasterDataError,
  isLastOwnerError,
  leaveCompany,
  myTenants,
  paymentAudit,
  pendingInvites,
  removeMember,
  resendInvite,
  resolveSession,
  saveMasterData,
  switchSession,
  team,
  withdrawInvite,
  type Role,
} from './auth.js';
import { DEMO_MASTER_DATA } from './seed-demo.js';
import { asRole, sqlState } from './test-support/seed.js';
import { accept, deliver, harness, IDLE, signInAs, uniqueEmail } from './test-support/auth.js';
import { hashToken, newToken } from './tokens.js';

// Companies, team, roles, invitations and master data against a real PostgreSQL (ADR-0016, security T5, T6).
const env = inject('db');
const h = harness(env);
afterAll(() => h.close());

const resolve = (secret: string) =>
  h.db.withAnonymous((tx) => resolveSession(tx, hashToken(secret), IDLE));

interface Person {
  email: string;
  userId: string;
  session: string;
}

/** A signed-in person who has created a company; their session now points at it. */
async function founder(name = 'Muster GmbH'): Promise<Person & { tenantId: string }> {
  const email = uniqueEmail('owner');
  const p = await signInAs(h, email);
  const next = newToken();
  const tenantId = await h.db.withUser(p.userId, (tx) =>
    createTenant(tx, {
      name,
      oldHash: hashToken(p.session),
      newHash: hashToken(next),
      idleSeconds: IDLE,
    }),
  );
  return { email, userId: p.userId, session: next, tenantId };
}

const asMember = <T>(
  p: { userId: string },
  tenantId: string,
  fn: Parameters<typeof h.db.withTenant<T>>[1],
) => h.db.withTenant({ tenantId, userId: p.userId }, fn);

/** Invites `email` into the tenant as `role`, delivers the mail and accepts it. */
async function join(
  owner: { userId: string; tenantId: string },
  role: Role,
  email = uniqueEmail(role),
): Promise<Person> {
  const advisorExpiresAt = role === 'advisor' ? new Date(Date.now() + 30 * 86_400_000) : null;
  await asMember(owner, owner.tenantId, (tx) =>
    createInvite(tx, { email, role, advisorExpiresAt }),
  );
  const mail = (await deliver(h)).get(email);
  if (!mail) throw new Error('no invitation mail');
  const { result, session } = await accept(h, mail.token, email);
  if (!result) throw new Error('invitation refused');
  return { email, userId: result.userId, session };
}

describe('creating a company', () => {
  it('makes the caller its owner, moves the session to it under a new id, and remembers the company', async () => {
    const p = await signInAs(h, uniqueEmail());
    const next = newToken();
    const tenantId = await h.db.withUser(p.userId, (tx) =>
      createTenant(tx, {
        name: 'Bäckerei Muster GmbH',
        oldHash: hashToken(p.session),
        newHash: hashToken(next),
        idleSeconds: IDLE,
      }),
    );
    expect(await resolve(p.session)).toBeNull();
    expect(await resolve(next)).toMatchObject({ userId: p.userId, tenantId, role: 'owner' });
    const mine = await h.db.withUser(p.userId, (tx) => myTenants(tx));
    expect(mine).toEqual([{ tenantId, name: 'Bäckerei Muster GmbH', role: 'owner' }]);
    // The next sign-in opens that company.
    const again = await signInAs(h, (await resolve(next))?.email ?? '');
    expect(await resolve(again.session)).toMatchObject({ tenantId, role: 'owner' });
  });

  it('refuses a session that belongs to someone else, a missing user context and an empty name', async () => {
    const a = await signInAs(h, uniqueEmail());
    const b = await signInAs(h, uniqueEmail());
    const attempt = (userId: string, name = 'X GmbH') =>
      sqlState(
        h.db.withUser(userId, (tx) =>
          createTenant(tx, {
            name,
            oldHash: hashToken(a.session),
            newHash: hashToken(newToken()),
            idleSeconds: IDLE,
          }),
        ),
      );
    expect(await attempt(b.userId)).toBe('42501');
    expect(await attempt(a.userId, '   ')).toBe('23514');
    expect(await resolve(a.session)).not.toBeNull();
  });

  it('allows at most 5 companies per user', async () => {
    const p = await founder('Eins');
    let session = p.session;
    for (let i = 2; i <= 5; i++) {
      const next = newToken();
      await h.db.withUser(p.userId, (tx) =>
        createTenant(tx, {
          name: `Firma ${String(i)}`,
          oldHash: hashToken(session),
          newHash: hashToken(next),
          idleSeconds: IDLE,
        }),
      );
      session = next;
    }
    const sixth = await sqlState(
      h.db.withUser(p.userId, (tx) =>
        createTenant(tx, {
          name: 'Sechs',
          oldHash: hashToken(session),
          newHash: hashToken(newToken()),
          idleSeconds: IDLE,
        }),
      ),
    );
    expect(sixth).toBe('55000');
  });

  it('lists only the companies of the user, and a tenant switch needs a membership', async () => {
    const a = await founder('Firma A');
    const b = await founder('Firma B');
    expect((await h.db.withUser(a.userId, (tx) => myTenants(tx))).map((t) => t.name)).toEqual([
      'Firma A',
    ]);
    const moved = await h.db.withUser(a.userId, (tx) =>
      switchSession(tx, {
        oldHash: hashToken(a.session),
        newHash: hashToken(newToken()),
        tenantId: b.tenantId,
        idleSeconds: IDLE,
      }),
    );
    expect(moved).toBe(false);
  });

  it('the app role cannot insert a tenant directly', async () => {
    const p = await signInAs(h, uniqueEmail());
    expect(
      await sqlState(
        h.db.withUser(p.userId, (tx) => tx.query(`INSERT INTO tenants (name) VALUES ('Direkt')`)),
      ),
    ).toBe('42501');
  });
});

describe('invitations', () => {
  it('an owner invites; the invitee accepts and is a member with a session in that company', async () => {
    const owner = await founder();
    const email = uniqueEmail('new');
    await asMember(owner, owner.tenantId, (tx) =>
      createInvite(tx, { email, role: 'member', advisorExpiresAt: null }),
    );
    const mail = (await deliver(h)).get(email);
    expect(mail?.kind).toBe('invite');
    const { result, session } = await accept(h, mail?.token ?? '', email);
    expect(result?.tenantId).toBe(owner.tenantId);
    expect(await resolve(session)).toMatchObject({
      email,
      tenantId: owner.tenantId,
      role: 'member',
    });
    const members = await asMember(owner, owner.tenantId, (tx) => team(tx));
    expect(members.map((m) => m.email).sort()).toEqual([owner.email, email].sort());
  });

  it('is single use', async () => {
    const owner = await founder();
    const email = uniqueEmail();
    await asMember(owner, owner.tenantId, (tx) =>
      createInvite(tx, { email, role: 'member', advisorExpiresAt: null }),
    );
    const token = (await deliver(h)).get(email)?.token ?? '';
    expect((await accept(h, token, email)).result).not.toBeNull();
    const second = await accept(h, token, email);
    expect(second.result).toBeNull();
    expect(await resolve(second.session)).toBeNull();
  });

  it('expires after 7 days', async () => {
    const owner = await founder();
    const email = uniqueEmail();
    await asMember(owner, owner.tenantId, (tx) =>
      createInvite(tx, { email, role: 'member', advisorExpiresAt: null }),
    );
    const token = (await deliver(h)).get(email)?.token ?? '';
    const days = await asRole<{ d: number }>(
      env.migratorUrl,
      `SELECT extract(day FROM expires_at - created_at)::int AS d FROM invites WHERE email = $1`,
      [email],
    );
    expect(days.rows[0]?.d).toBe(7);
    await asRole(
      env.migratorUrl,
      `UPDATE invites SET expires_at = now() - interval '1 second' WHERE email = $1`,
      [email],
    );
    expect((await accept(h, token, email)).result).toBeNull();
  });

  it('is bound to the invited address', async () => {
    const owner = await founder();
    const email = uniqueEmail();
    await asMember(owner, owner.tenantId, (tx) =>
      createInvite(tx, { email, role: 'member', advisorExpiresAt: null }),
    );
    const token = (await deliver(h)).get(email)?.token ?? '';
    const other = await accept(h, token, uniqueEmail('other'));
    expect(other.result).toBeNull();
    expect((await accept(h, token, email.toUpperCase())).result).not.toBeNull();
  });

  it('stores only the token hash, and a new mail replaces the old link', async () => {
    const owner = await founder();
    const email = uniqueEmail();
    const id = await asMember(owner, owner.tenantId, (tx) =>
      createInvite(tx, { email, role: 'member', advisorExpiresAt: null }),
    );
    const first = (await deliver(h)).get(email)?.token ?? '';
    const rows = await asRole<{ token_hash: Buffer }>(
      env.migratorUrl,
      'SELECT token_hash FROM invites WHERE id = $1',
      [id],
    );
    expect(rows.rows[0]?.token_hash.equals(hashToken(first))).toBe(true);
    expect(await asMember(owner, owner.tenantId, (tx) => resendInvite(tx, id))).toBe(true);
    const second = (await deliver(h)).get(email)?.token ?? '';
    expect((await accept(h, first, email)).result).toBeNull();
    expect((await accept(h, second, email)).result).not.toBeNull();
  });

  it('only an owner invites, resends, lists or withdraws', async () => {
    const owner = await founder();
    const member = await join(owner, 'member');
    const advisor = await join(owner, 'advisor');
    const email = uniqueEmail();
    const id = await asMember(owner, owner.tenantId, (tx) =>
      createInvite(tx, { email, role: 'member', advisorExpiresAt: null }),
    );
    for (const p of [member, advisor]) {
      expect(
        await sqlState(
          asMember(p, owner.tenantId, (tx) =>
            createInvite(tx, { email: uniqueEmail(), role: 'member', advisorExpiresAt: null }),
          ),
        ),
      ).toBe('42501');
      expect(await sqlState(asMember(p, owner.tenantId, (tx) => resendInvite(tx, id)))).toBe(
        '42501',
      );
      expect(await asMember(p, owner.tenantId, (tx) => pendingInvites(tx))).toEqual([]);
      expect(await asMember(p, owner.tenantId, (tx) => withdrawInvite(tx, id))).toBe(false);
    }
    expect(await asMember(owner, owner.tenantId, (tx) => pendingInvites(tx))).toHaveLength(1);
    expect(await asMember(owner, owner.tenantId, (tx) => withdrawInvite(tx, id))).toBe(true);
    await deliver(h);
  });

  it('an owner of another company cannot invite into this one', async () => {
    const a = await founder();
    const b = await founder();
    expect(
      await sqlState(
        h.db.withTenant({ tenantId: a.tenantId, userId: b.userId }, (tx) =>
          createInvite(tx, { email: uniqueEmail(), role: 'member', advisorExpiresAt: null }),
        ),
      ),
    ).toBe('42501');
  });

  it('an advisor invitation needs an end date within a year; other roles must not have one', async () => {
    const owner = await founder();
    const invite = (role: Role, days: number | null) =>
      sqlState(
        asMember(owner, owner.tenantId, (tx) =>
          createInvite(tx, {
            email: uniqueEmail(),
            role,
            advisorExpiresAt: days === null ? null : new Date(Date.now() + days * 86_400_000),
          }),
        ),
      );
    expect(await invite('advisor', null)).toBe('22023');
    expect(await invite('advisor', -1)).toBe('22023');
    expect(await invite('advisor', 400)).toBe('22023');
    expect(await invite('member', 30)).toBe('22023');
    expect(await invite('advisor', 30)).toBe('no error');
    await deliver(h);
  });

  it('an advisor whose period ended before acceptance cannot accept', async () => {
    const owner = await founder();
    const email = uniqueEmail();
    await asMember(owner, owner.tenantId, (tx) =>
      createInvite(tx, {
        email,
        role: 'advisor',
        advisorExpiresAt: new Date(Date.now() + 86_400_000),
      }),
    );
    const token = (await deliver(h)).get(email)?.token ?? '';
    await asRole(
      env.migratorUrl,
      `UPDATE invites SET advisor_expires_at = now() - interval '1 minute' WHERE email = $1`,
      [email],
    );
    expect((await accept(h, token, email)).result).toBeNull();
  });

  it('refuses to invite an existing member, and an invitation to a member who joined meanwhile stays open', async () => {
    const owner = await founder();
    const member = await join(owner, 'member');
    expect(
      await sqlState(
        asMember(owner, owner.tenantId, (tx) =>
          createInvite(tx, { email: member.email, role: 'member', advisorExpiresAt: null }),
        ),
      ),
    ).toBe('55000');
    const email = uniqueEmail();
    await asMember(owner, owner.tenantId, (tx) =>
      createInvite(tx, { email, role: 'member', advisorExpiresAt: null }),
    );
    const token = (await deliver(h)).get(email)?.token ?? '';
    await asRole(env.migratorUrl, `INSERT INTO users (email) VALUES ($1)`, [email]);
    await asRole(
      env.migratorUrl,
      `INSERT INTO memberships (tenant_id, user_id, role) SELECT $1, id, 'member' FROM users WHERE email = $2`,
      [owner.tenantId, email],
    );
    expect(await sqlState(accept(h, token, email))).toBe('55000');
    const open = await asRole(
      env.migratorUrl,
      `SELECT 1 FROM invites WHERE email = $1 AND accepted_at IS NULL`,
      [email],
    );
    expect(open.rowCount).toBe(1);
  });

  it('allows 20 open invitations at most', async () => {
    const owner = await founder();
    for (let i = 0; i < 20; i++) {
      await asMember(owner, owner.tenantId, (tx) =>
        createInvite(tx, {
          email: uniqueEmail(`bulk${String(i)}`),
          role: 'member',
          advisorExpiresAt: null,
        }),
      );
    }
    expect(
      await sqlState(
        asMember(owner, owner.tenantId, (tx) =>
          createInvite(tx, { email: uniqueEmail(), role: 'member', advisorExpiresAt: null }),
        ),
      ),
    ).toBe('55000');
    await deliver(h);
  });
});

describe('the last owner', () => {
  it('cannot be removed or demoted, and the error is recognisable', async () => {
    const owner = await founder();
    const removal = asMember(owner, owner.tenantId, (tx) => removeMember(tx, owner.userId));
    await expect(removal).rejects.toSatisfy(isLastOwnerError);
    const demotion = asMember(owner, owner.tenantId, (tx) =>
      changeRole(tx, { userId: owner.userId, role: 'member', advisorExpiresAt: null }),
    );
    await expect(demotion).rejects.toSatisfy(isLastOwnerError);
    expect(await resolve(owner.session)).toMatchObject({ role: 'owner' });
  });

  it('can leave or be demoted once another owner exists', async () => {
    const owner = await founder();
    const second = await join(owner, 'owner');
    expect(
      await asMember(owner, owner.tenantId, (tx) =>
        changeRole(tx, { userId: owner.userId, role: 'member', advisorExpiresAt: null }),
      ),
    ).toBe(true);
    await expect(
      asMember(second, owner.tenantId, (tx) => removeMember(tx, second.userId)),
    ).rejects.toSatisfy(isLastOwnerError);
  });

  it('two owners cannot demote each other at the same moment', async () => {
    for (let round = 0; round < 5; round++) {
      const owner = await founder();
      const second = await join(owner, 'owner');
      const results = await Promise.allSettled([
        asMember(owner, owner.tenantId, (tx) =>
          changeRole(tx, { userId: second.userId, role: 'member', advisorExpiresAt: null }),
        ),
        asMember(second, owner.tenantId, (tx) =>
          changeRole(tx, { userId: owner.userId, role: 'member', advisorExpiresAt: null }),
        ),
      ]);
      const owners = await asRole<{ n: string }>(
        env.migratorUrl,
        `SELECT count(*) AS n FROM memberships WHERE tenant_id = $1 AND role = 'owner'`,
        [owner.tenantId],
      );
      expect(
        Number(owners.rows[0]?.n),
        JSON.stringify(results.map((r) => r.status)),
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it('does not stop a company from being deleted with its members', async () => {
    const owner = await founder();
    await asRole(env.migratorUrl, 'DELETE FROM tenants WHERE id = $1', [owner.tenantId]);
    expect(
      (
        await asRole(env.migratorUrl, 'SELECT 1 FROM memberships WHERE tenant_id = $1', [
          owner.tenantId,
        ])
      ).rowCount,
    ).toBe(0);
  });
});

describe('leaving a company', () => {
  it('lets any member and advisor leave, ends their sessions there, and keeps the owner', async () => {
    const owner = await founder();
    const member = await join(owner, 'member');
    const advisor = await join(owner, 'advisor');
    for (const p of [member, advisor]) {
      expect(await asMember(p, owner.tenantId, (tx) => leaveCompany(tx))).toBe(true);
      expect(await resolve(p.session)).toBeNull();
    }
    expect((await asMember(owner, owner.tenantId, (tx) => team(tx))).map((m) => m.email)).toEqual([
      owner.email,
    ]);
  });

  it('refuses the last owner, and lets an owner leave once another exists', async () => {
    const owner = await founder();
    await expect(asMember(owner, owner.tenantId, (tx) => leaveCompany(tx))).rejects.toSatisfy(
      isLastOwnerError,
    );
    const second = await join(owner, 'owner');
    expect(await asMember(owner, owner.tenantId, (tx) => leaveCompany(tx))).toBe(true);
    await expect(asMember(second, owner.tenantId, (tx) => leaveCompany(tx))).rejects.toSatisfy(
      isLastOwnerError,
    );
  });

  it('only ever removes the caller’s own membership, in the current company', async () => {
    const a = await founder();
    const b = await founder();
    const member = await join(a, 'member');
    expect(
      await sqlState(
        h.db.withTenant({ tenantId: b.tenantId, userId: member.userId }, (tx) => leaveCompany(tx)),
      ),
    ).toBe('no error');
    expect((await asMember(a, a.tenantId, (tx) => team(tx))).map((m) => m.email).sort()).toEqual(
      [a.email, member.email].sort(),
    );
  });
});

describe('roles and sessions', () => {
  it('removing a member ends their sessions for that company and no other', async () => {
    const owner = await founder();
    const member = await join(owner, 'member');
    expect(await resolve(member.session)).not.toBeNull();
    expect(await asMember(owner, owner.tenantId, (tx) => removeMember(tx, member.userId))).toBe(
      true,
    );
    expect(await resolve(member.session)).toBeNull();
    const other = await signInAs(h, member.email);
    expect(await resolve(other.session)).toMatchObject({ tenantId: null });
  });

  it('a changed role ends that user’s sessions in the company, so they sign in again under a new id', async () => {
    const owner = await founder();
    const member = await join(owner, 'member');
    expect(
      await asMember(owner, owner.tenantId, (tx) =>
        changeRole(tx, { userId: member.userId, role: 'owner', advisorExpiresAt: null }),
      ),
    ).toBe(true);
    expect(await resolve(member.session)).toBeNull();
    const again = await signInAs(h, member.email);
    expect(await resolve(again.session)).toMatchObject({ tenantId: owner.tenantId, role: 'owner' });
  });

  it('a member cannot change roles or remove people; an advisor neither', async () => {
    const owner = await founder();
    const member = await join(owner, 'member');
    const advisor = await join(owner, 'advisor');
    for (const p of [member, advisor]) {
      expect(
        await asMember(p, owner.tenantId, (tx) =>
          changeRole(tx, { userId: p.userId, role: 'owner', advisorExpiresAt: null }),
        ),
      ).toBe(false);
      expect(await asMember(p, owner.tenantId, (tx) => removeMember(tx, owner.userId))).toBe(false);
    }
  });

  it('an expired advisor loses the tenant on the next request', async () => {
    const owner = await founder();
    const advisor = await join(owner, 'advisor');
    expect(await resolve(advisor.session)).toMatchObject({
      role: 'advisor',
      tenantId: owner.tenantId,
    });
    await asRole(
      env.migratorUrl,
      `ALTER TABLE memberships DISABLE TRIGGER memberships_end_sessions_update`,
    );
    try {
      await asRole(
        env.migratorUrl,
        `UPDATE memberships SET advisor_expires_at = now() - interval '1 minute' WHERE user_id = $1`,
        [advisor.userId],
      );
    } finally {
      await asRole(
        env.migratorUrl,
        `ALTER TABLE memberships ENABLE TRIGGER memberships_end_sessions_update`,
      );
    }
    expect(await resolve(advisor.session)).toMatchObject({ tenantId: null, role: null });
  });

  it('the role matrix of packages/core agrees with what the database lets each role do', async () => {
    const owner = await founder();
    const people: Record<Role, { userId: string }> = {
      owner,
      member: await join(owner, 'member'),
      advisor: await join(owner, 'advisor'),
    };
    for (const role of ['owner', 'member', 'advisor'] as const) {
      const p = people[role];
      const read =
        (await asMember(p, owner.tenantId, (tx) => tx.query('SELECT 1 FROM customers')))
          .rowCount !== null;
      const write =
        (await sqlState(
          asMember(p, owner.tenantId, (tx) =>
            tx.query(
              'INSERT INTO customers (tenant_id, name) VALUES (app.current_tenant_id(), $1)',
              ['K'],
            ),
          ),
        )) === 'no error';
      const manage =
        (await sqlState(
          asMember(p, owner.tenantId, (tx) =>
            createInvite(tx, { email: uniqueEmail(), role: 'member', advisorExpiresAt: null }),
          ),
        )) === 'no error';
      for (const action of ACTIONS) {
        const level = ACTION_LEVEL[action];
        const database = level === 'read' ? read : level === 'write' ? write : manage;
        // The matrix may be stricter than the database (an advisor does not see the team), never looser.
        if (can(role, action)) expect(database, `${role} ${action}`).toBe(true);
      }
    }
    await deliver(h);
  });
});

describe('master data', () => {
  it('an owner saves and reads it back; the contract is validated both ways', async () => {
    const owner = await founder();
    expect(await asMember(owner, owner.tenantId, (tx) => getMasterData(tx))).toBeNull();
    await asMember(owner, owner.tenantId, (tx) => saveMasterData(tx, DEMO_MASTER_DATA));
    expect(await asMember(owner, owner.tenantId, (tx) => getMasterData(tx))).toEqual(
      DEMO_MASTER_DATA,
    );
    await expect(
      asMember(owner, owner.tenantId, (tx) =>
        saveMasterData(tx, {
          ...DEMO_MASTER_DATA,
          payment: { ...DEMO_MASTER_DATA.payment, iban: 'DE89370400440532013001' },
        }),
      ),
    ).rejects.toBeInstanceOf(InvalidMasterDataError);
    await expect(
      asMember(owner, owner.tenantId, (tx) => saveMasterData(tx, { seller: {} })),
    ).rejects.toBeInstanceOf(InvalidMasterDataError);
  });

  it('a member and an advisor read it but cannot write it; another company sees nothing', async () => {
    const owner = await founder();
    await asMember(owner, owner.tenantId, (tx) => saveMasterData(tx, DEMO_MASTER_DATA));
    const member = await join(owner, 'member');
    const advisor = await join(owner, 'advisor');
    const stranger = await founder();
    for (const p of [member, advisor]) {
      expect(await asMember(p, owner.tenantId, (tx) => getMasterData(tx))).toEqual(
        DEMO_MASTER_DATA,
      );
      expect(
        await sqlState(asMember(p, owner.tenantId, (tx) => saveMasterData(tx, DEMO_MASTER_DATA))),
      ).toBe('42501');
      expect(
        await sqlState(
          asMember(p, owner.tenantId, (tx) =>
            tx.query(`UPDATE tenant_master_data SET master = '{}'`),
          ),
        ),
      ).toBe('no error');
    }
    expect(await asMember(owner, owner.tenantId, (tx) => getMasterData(tx))).toEqual(
      DEMO_MASTER_DATA,
    );
    expect(await asMember(stranger, stranger.tenantId, (tx) => getMasterData(tx))).toBeNull();
    expect(
      await sqlState(
        h.db.withTenant({ tenantId: owner.tenantId, userId: stranger.userId }, (tx) =>
          getMasterData(tx),
        ),
      ),
    ).toBe('no error');
    expect(
      await h.db.withTenant({ tenantId: owner.tenantId, userId: stranger.userId }, (tx) =>
        getMasterData(tx),
      ),
    ).toBeNull();
  });

  it('logs every IBAN and BIC change with both values masked except the last 4, and nothing else', async () => {
    const owner = await founder();
    await asMember(owner, owner.tenantId, (tx) => saveMasterData(tx, DEMO_MASTER_DATA));
    const changed = {
      ...DEMO_MASTER_DATA,
      payment: { ...DEMO_MASTER_DATA.payment, iban: 'DE02120300000000202051', bic: 'BYLADEM1001' },
    };
    await asMember(owner, owner.tenantId, (tx) => saveMasterData(tx, changed));
    // Same payment details again, other seller field: no entry.
    await asMember(owner, owner.tenantId, (tx) =>
      saveMasterData(tx, { ...changed, seller: { ...changed.seller, name: 'Neuer Name GmbH' } }),
    );
    const log = await asMember(owner, owner.tenantId, (tx) => paymentAudit(tx));
    const text = JSON.stringify(log);
    expect(text).not.toContain('DE89370400440532013000');
    expect(text).not.toContain('DE02120300000000202051');
    const pairs = (field: 'iban' | 'bic') =>
      log.filter((e) => e.field === field).map((e) => [e.oldMasked, e.newMasked]);
    // Newest first: the change, then the first save (no old value).
    expect(pairs('iban')).toEqual([
      ['*'.repeat(18) + '3000', '*'.repeat(18) + '2051'],
      [null, '*'.repeat(18) + '3000'],
    ]);
    expect(pairs('bic')).toEqual([
      ['*'.repeat(7) + 'FXXX', '*'.repeat(7) + '1001'],
      [null, '*'.repeat(7) + 'FXXX'],
    ]);
    expect(log).toHaveLength(4);
    expect(log.every((e) => e.userId === owner.userId)).toBe(true);
  });

  it('the log is read only for the app role, and only owners can read it', async () => {
    const owner = await founder();
    await asMember(owner, owner.tenantId, (tx) => saveMasterData(tx, DEMO_MASTER_DATA));
    const member = await join(owner, 'member');
    expect(await asMember(member, owner.tenantId, (tx) => paymentAudit(tx))).toEqual([]);
    for (const sql of [
      `INSERT INTO master_data_audit (tenant_id, field) VALUES (app.current_tenant_id(), 'iban')`,
      `UPDATE master_data_audit SET new_masked = 'x'`,
      'DELETE FROM master_data_audit',
    ]) {
      expect(await sqlState(asMember(owner, owner.tenantId, (tx) => tx.query(sql))), sql).toBe(
        '42501',
      );
    }
  });

  it('the database stamps who changed it; the caller cannot choose', async () => {
    const owner = await founder();
    await asMember(owner, owner.tenantId, (tx) => saveMasterData(tx, DEMO_MASTER_DATA));
    const row = await asRole<{ updated_by: string }>(
      env.migratorUrl,
      'SELECT updated_by FROM tenant_master_data WHERE tenant_id = $1',
      [owner.tenantId],
    );
    expect(row.rows[0]?.updated_by).toBe(owner.userId);
    expect(
      await sqlState(
        asMember(owner, owner.tenantId, (tx) =>
          tx.query('UPDATE tenant_master_data SET updated_by = $1', [randomUUID()]),
        ),
      ),
    ).toBe('42501');
  });
});
