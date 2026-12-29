import { can } from '@durchschlag/core';
import { demoSandbox, myTenants, sharedDb, type MyTenant, type Role } from '@durchschlag/db';

import { isOperator } from '../observability/operator';
import { currentCaller } from './context';

// What the app shell shows about the signed-in user. A database problem must not take every page down, so a failure
// reads as "not signed in": the shell then offers the sign-in link, and the pages that need a session check it
// themselves.

export interface AccountView {
  readonly email: string;
  readonly kind: 'user' | 'demo';
  readonly tenantId: string | null;
  readonly role: Role | null;
  readonly companies: readonly MyTenant[];
  /** Only for the visitor of a demo sandbox (ADR-0006). */
  readonly demo: {
    readonly expiresAt: Date;
    readonly ready: boolean;
    readonly incomplete: boolean;
  } | null;
  /** What the role may open in the settings area. */
  readonly canReadTeam: boolean;
  readonly canReadCompany: boolean;
  readonly canReadBilling: boolean;
  readonly canReadCustomers: boolean;
  /** Runs this installation (OPERATOR_EMAILS): sees the figures on /operator. */
  readonly operator: boolean;
}

export async function accountView(): Promise<AccountView | null> {
  try {
    const caller = await currentCaller();
    if (caller === null) return null;
    const companies = await sharedDb().withUser(caller.userId, (tx) => myTenants(tx));
    const { tenantId, userId } = caller;
    const sandbox =
      caller.kind === 'demo' && tenantId !== null
        ? await sharedDb().withTenant({ tenantId, userId }, demoSandbox)
        : null;
    return {
      email: caller.email,
      kind: caller.kind,
      tenantId: caller.tenantId,
      role: caller.role,
      companies,
      demo: sandbox && {
        expiresAt: sandbox.expiresAt,
        ready: sandbox.seedState === 'ready',
        incomplete: sandbox.seedIncomplete,
      },
      canReadTeam: can(caller.role, 'team.read'),
      canReadCompany: can(caller.role, 'masterData.read'),
      canReadBilling: can(caller.role, 'billing.read'),
      canReadCustomers: can(caller.role, 'customer.read'),
      operator: isOperator(caller, process.env),
    };
  } catch {
    return null;
  }
}
