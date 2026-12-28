import type { Member } from '../auth/context';
import { inTenant } from '../auth/context';
import { intakeStorage } from '../intake/server';
import type { IntakeDeps } from '../intake/service';

// The intake of the company of the session, a real one or a demo sandbox: the use cases of lib/intake/service.ts.
// Files are stored under the tenant's own prefix (ADR-0013, security T2).
export const memberDeps = (member: Member): IntakeDeps => ({
  tenantId: member.tenantId,
  storage: intakeStorage(),
  withTenant: (fn) => inTenant(member, fn),
});
