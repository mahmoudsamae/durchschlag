import { json } from '../../../../lib/intake/server';
import { withRequest } from '../../../../lib/observability/request';

// GET /api/health/live: the process answers. It looks at nothing else, so a container is only restarted when that would
// help: a validator that is down must not restart the web app (ADR-0022).

export const dynamic = 'force-dynamic';

export const GET = withRequest(
  '/api/health/live',
  () => Promise.resolve(json({ status: 'alive' }, 200)),
  { quiet: true },
);
