import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  queue: (): Promise<{ waiting: number; oldestSeconds: number }> =>
    Promise.resolve({ waiting: 0, oldestSeconds: 0 }),
  base: '',
}));
vi.mock('@durchschlag/db', () => ({
  queueHealth: () => undefined,
  sharedDb: () => ({ withAnonymous: () => hoisted.queue() }),
}));
vi.mock('@durchschlag/einvoice', () => ({
  localServices: () => ({
    kosit: { baseUrl: `${hoisted.base}/kosit/` },
    mustang: { baseUrl: `${hoisted.base}/` },
    gotenberg: { baseUrl: `${hoisted.base}/` },
  }),
}));
vi.mock('next/headers', () => ({ headers: () => Promise.reject(new Error('outside')) }));

import { assertHealthConfig, cachedHealth, checkHealth, type HealthProbes } from './health';

const fine: HealthProbes = {
  queue: () => Promise.resolve({ waiting: 3, oldestSeconds: 2 }),
  kosit: () => Promise.resolve(),
  mustang: () => Promise.resolve(),
  gotenberg: () => Promise.resolve(),
};
const UP = { database: 'up', queue: 'up', kosit: 'up', mustang: 'up', gotenberg: 'up' };
const never = () => new Promise<never>(() => {});
const broken = () => Promise.reject(new Error('ECONNREFUSED 10.0.0.5'));

describe('readiness', () => {
  it('is ready when everything answers', async () => {
    expect(await checkHealth(fine)).toMatchObject({ ready: true, checks: UP });
  });

  it.each(['kosit', 'mustang', 'gotenberg'] as const)(
    'names %s when it refuses or hangs, and only that one',
    async (name) => {
      for (const probe of [broken, never]) {
        const health = await checkHealth({ ...fine, [name]: probe }, 50);
        expect(health).toMatchObject({ ready: false, checks: { ...UP, [name]: 'down' } });
      }
    },
  );

  it('without the database the queue is not reported as fine', async () => {
    for (const queue of [broken, never]) {
      expect(await checkHealth({ ...fine, queue }, 50)).toMatchObject({
        ready: false,
        checks: { ...UP, database: 'down', queue: 'down' },
      });
    }
  });

  it('sees a dead worker: the oldest job waits for more than five minutes', async () => {
    const at = (oldestSeconds: number) =>
      checkHealth({ ...fine, queue: () => Promise.resolve({ waiting: 1, oldestSeconds }) });
    expect((await at(300)).ready).toBe(true);
    expect(await at(301)).toMatchObject({ ready: false, checks: { ...UP, queue: 'down' } });
  });

  it('checks side by side: four slow services take one timeout, not four', async () => {
    const started = performance.now();
    await checkHealth({ queue: never, kosit: never, mustang: never, gotenberg: never }, 200);
    expect(performance.now() - started).toBeLessThan(600);
  });
});

describe('the cache', () => {
  it('asks once for many callers, and again after five seconds', async () => {
    let now = 0;
    const check = vi.fn(() => checkHealth(fine));
    const health = cachedHealth(check, () => now);
    await Promise.all(Array.from({ length: 20 }, () => health()));
    now = 4_999;
    await health();
    expect(check).toHaveBeenCalledTimes(1);
    now = 5_000;
    await health();
    expect(check).toHaveBeenCalledTimes(2);
  });
});

describe('the two addresses', () => {
  let server: Server;
  let failing = '';
  let asked = 0;
  beforeEach(async () => {
    vi.resetModules();
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    failing = '';
    asked = 0;
    server = createServer((request, response) => {
      asked += 1;
      response.setHeader('Server', 'Secret/1.2.3');
      response.statusCode = failing !== '' && request.url?.includes(failing) ? 503 : 200;
      response.end('version 1.2.3');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    hoisted.base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    hoisted.queue = () => Promise.resolve({ waiting: 7, oldestSeconds: 42 });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await new Promise((resolve) => server.close(resolve));
  });
  const ready = async (authorization?: string) => {
    const { GET } = await import('../../app/api/health/ready/route');
    const response = await GET(
      new Request('http://localhost/api/health/ready', {
        headers: authorization === undefined ? {} : { authorization },
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const TOKEN = 't'.repeat(40);

  it('ready: up or down per name, no number, version or address for the public', async () => {
    vi.stubEnv('HEALTH_TOKEN', TOKEN);
    expect(await ready()).toEqual({ status: 200, body: { status: 'ready', checks: UP } });
    expect((await ready('Bearer wrong')).body).not.toHaveProperty('queue');
    expect((await ready(TOKEN)).body).not.toHaveProperty('queue');
    expect((await ready(`Bearer ${TOKEN}`)).body).toMatchObject({
      queue: { waiting: 7, oldestSeconds: 42 },
    });
  });

  it('without a configured token nobody gets the numbers', async () => {
    vi.stubEnv('HEALTH_TOKEN', '');
    for (const sent of ['Bearer ', 'Bearer undefined', ''])
      expect((await ready(sent)).body).not.toHaveProperty('queue');
  });

  it('ready: 503 when a service is down', async () => {
    failing = '/health';
    const answer = await ready();
    expect(answer.status).toBe(503);
    expect(answer.body).toEqual({
      status: 'not_ready',
      checks: { ...UP, mustang: 'down', gotenberg: 'down' },
    });
  });

  it('live asks nobody, so a service that is down never restarts the web app', async () => {
    hoisted.queue = broken;
    failing = '/';
    const { GET } = await import('../../app/api/health/live/route');
    const response = await GET(new Request('http://localhost/api/health/live'));
    expect([response.status, await response.json()]).toEqual([200, { status: 'alive' }]);
    expect(asked).toBe(0);
  });

  it('a token that is easy to guess stops the server, without printing it', () => {
    expect(() => {
      assertHealthConfig({ HEALTH_TOKEN: 'geheim' });
    }).toThrow(/^HEALTH_TOKEN must have at least 32 characters$/);
    assertHealthConfig({ HEALTH_TOKEN: TOKEN });
    assertHealthConfig({});
  });
});
