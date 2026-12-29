import { json } from '../../../../lib/intake/server';
import {
  cachedHealth,
  CHECK_NAMES,
  checkHealth,
  defaultProbes,
  maySeeDetails,
} from '../../../../lib/observability/health';
import { noteFailure, withRequest } from '../../../../lib/observability/request';

// GET /api/health/ready: 200 when everything the work needs is there, else 503 with what is down (ADR-0022). For
// monitoring, NOT for restarting containers. The numbers only with `Authorization: Bearer <HEALTH_TOKEN>`.

export const dynamic = 'force-dynamic';

const health = cachedHealth(() => checkHealth(defaultProbes()));

export const GET = withRequest(
  '/api/health/ready',
  async (request: Request): Promise<Response> => {
    const { ready, checks, queue, latencyMs } = await health();
    const down = CHECK_NAMES.find((name) => checks[name] === 'down');
    if (down) noteFailure(undefined, `${down}_down`);
    return json(
      {
        status: ready ? 'ready' : 'not_ready',
        checks,
        ...(maySeeDetails(request.headers.get('authorization'), process.env)
          ? { queue, latencyMs }
          : {}),
      },
      ready ? 200 : 503,
    );
  },
  { quiet: true },
);
