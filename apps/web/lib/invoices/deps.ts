import type { Member } from '../auth/context';
import { inTenant } from '../auth/context';
import { intakeStorage } from '../intake/server';
import type { IntakeDeps } from '../intake/service';

// The intake of a real company: the same use cases as the demo's (lib/intake/service.ts), working in the session's
// tenant instead of the demo tenant. Files are stored under the tenant's own prefix (ADR-0013, security T2).
export const memberDeps = (member: Member): IntakeDeps => ({
  tenantId: member.tenantId,
  storage: intakeStorage(),
  withTenant: (fn) => inTenant(member, fn),
});
