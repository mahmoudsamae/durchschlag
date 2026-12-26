// Who may do what inside a tenant (ADR-0016). The matrix is data: the server checks it before every action, the
// tests walk it as a table, and a database test compares it with the row level security policies, which are the
// real backstop (ADR-0002). An advisor reads and exports only, and always for a limited time (a database constraint).

export const ROLES = ['owner', 'member', 'advisor'] as const;
export type Role = (typeof ROLES)[number];

export const ACTIONS = [
  'invoice.read',
  'invoice.export',
  'invoice.write',
  'upload.create',
  'masterData.read',
  'masterData.write',
  'team.read',
  'team.manage',
  'billing.read',
  'billing.manage',
  'customer.read',
  'customer.write',
  'incoming.read',
  'incoming.export',
  'incoming.write',
] as const;
export type Action = (typeof ACTIONS)[number];

export const ROLE_MATRIX: Readonly<Record<Role, readonly Action[]>> = {
  owner: ACTIONS,
  member: [
    'invoice.read',
    'invoice.export',
    'invoice.write',
    'upload.create',
    'masterData.read',
    'team.read',
    'billing.read',
    'customer.read',
    'customer.write',
    'incoming.read',
    'incoming.export',
    'incoming.write',
  ],
  advisor: [
    'invoice.read',
    'invoice.export',
    'masterData.read',
    'customer.read',
    'incoming.read',
    'incoming.export',
  ],
};

/**
 * What the database policies call the action: `read` (every role of the tenant), `write` (owner and member),
 * `owner` (owner only). Used to check that the matrix and the policies agree; `export` reads, so it is `read`.
 */
export const ACTION_LEVEL: Readonly<Record<Action, 'read' | 'write' | 'owner'>> = {
  'invoice.read': 'read',
  'invoice.export': 'read',
  'invoice.write': 'write',
  'upload.create': 'write',
  'masterData.read': 'read',
  'masterData.write': 'owner',
  'team.read': 'read',
  'team.manage': 'owner',
  'billing.read': 'read',
  'billing.manage': 'owner',
  'customer.read': 'read',
  'customer.write': 'write',
  'incoming.read': 'read',
  'incoming.export': 'read',
  'incoming.write': 'write',
};

/** True when `role` may do `action`. A null role (no membership, expired advisor) may do nothing. */
export function can(role: Role | null | undefined, action: Action): boolean {
  if (role === null || role === undefined) return false;
  return ROLE_MATRIX[role].includes(action);
}
