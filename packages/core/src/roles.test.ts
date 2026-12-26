import { describe, expect, it } from 'vitest';

import { ACTION_LEVEL, ACTIONS, can, ROLE_MATRIX, ROLES, type Action, type Role } from './index.js';

// The role matrix as a table: every role against every action, written out so a change is a visible diff.
const EXPECTED: Record<Role, Record<Action, boolean>> = {
  owner: {
    'invoice.read': true,
    'invoice.export': true,
    'invoice.write': true,
    'upload.create': true,
    'masterData.read': true,
    'masterData.write': true,
    'team.read': true,
    'team.manage': true,
    'billing.read': true,
    'billing.manage': true,
    'customer.read': true,
    'customer.write': true,
    'incoming.read': true,
    'incoming.export': true,
    'incoming.write': true,
  },
  member: {
    'invoice.read': true,
    'invoice.export': true,
    'invoice.write': true,
    'upload.create': true,
    'masterData.read': true,
    'masterData.write': false,
    'team.read': true,
    'team.manage': false,
    'billing.read': true,
    'billing.manage': false,
    'customer.read': true,
    'customer.write': true,
    'incoming.read': true,
    'incoming.export': true,
    'incoming.write': true,
  },
  advisor: {
    'invoice.read': true,
    'invoice.export': true,
    'invoice.write': false,
    'upload.create': false,
    'masterData.read': true,
    'masterData.write': false,
    'team.read': false,
    'team.manage': false,
    'billing.read': false,
    'billing.manage': false,
    'customer.read': true,
    'customer.write': false,
    'incoming.read': true,
    'incoming.export': true,
    'incoming.write': false,
  },
};

describe('role matrix', () => {
  const cases = ROLES.flatMap((role) => ACTIONS.map((action) => [role, action] as const));

  it.each(cases)('%s / %s', (role, action) => {
    expect(can(role, action)).toBe(EXPECTED[role][action]);
  });

  it('has an entry for every role and action (the table above is complete)', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...ROLES].sort());
    for (const role of ROLES)
      expect(Object.keys(EXPECTED[role]).sort()).toEqual([...ACTIONS].sort());
  });

  it('gives no role anything outside the known actions', () => {
    for (const role of ROLES) for (const a of ROLE_MATRIX[role]) expect(ACTIONS).toContain(a);
  });

  it('denies a missing role (no membership, expired advisor)', () => {
    for (const action of ACTIONS) {
      expect(can(null, action)).toBe(false);
      expect(can(undefined, action)).toBe(false);
    }
  });

  it('is consistent with the levels the database policies use', () => {
    for (const action of ACTIONS) {
      const level = ACTION_LEVEL[action];
      expect(can('owner', action), action).toBe(true);
      expect(can('member', action), action).toBe(level !== 'owner' && EXPECTED.member[action]);
      // An advisor never writes, whatever the level says.
      if (level !== 'read') expect(can('advisor', action), action).toBe(false);
    }
  });
});
