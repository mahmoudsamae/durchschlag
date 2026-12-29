import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({ header: null as string | null }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve({ get: () => hoisted.header }),
}));

import de from '../../messages/de.json';
import en from '../../messages/en.json';
import { config, proxy } from '../../proxy';
import { noteFailure, requestId, withRequest } from './request';
import { PAGE_ROUTES, pageRoute } from './routes';

const WEB = join(import.meta.dirname, '..', '..');
const files = (dir: string): string[] =>
  readdirSync(join(WEB, dir), { recursive: true, encoding: 'utf8' }).map((f) =>
    join(dir, f).split(sep).join('/'),
  );
const read = (file: string): string => readFileSync(join(WEB, file), 'utf8');

let lines: Record<string, unknown>[] = [];
beforeEach(() => {
  lines = [];
  hoisted.header = null;
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the log is the only way out', () => {
  it('no console.* in the app, its libraries, the proxy and the instrumentation', () => {
    const sources = [...files('app'), ...files('lib'), 'proxy.ts', 'instrumentation.ts'].filter(
      (f) => /\.tsx?$/.test(f) && !/\.test\.ts$/.test(f),
    );
    expect(sources.length).toBeGreaterThan(100);
    for (const file of sources) {
      expect(read(file), file).not.toMatch(/\bconsole\s*\./);
      if (file !== 'lib/observability/log.ts')
        expect(read(file), file).not.toMatch(/process\.(stdout|stderr)/);
    }
  });

  it('every API route is wrapped, under its own pattern', () => {
    const routes = files('app').filter((f) => f.endsWith('/route.ts'));
    expect(routes.length).toBeGreaterThanOrEqual(9);
    for (const file of routes) {
      const source = read(file);
      const pattern = `/${relative('app', file)
        .split(sep)
        .join('/')
        .replace(/\/route\.ts$/, '')}`;
      const methods = source.match(/export\s+(?:async\s+)?(?:function|const)\s+[A-Z]+\b/g) ?? [];
      const wrapped = [...source.matchAll(/= withRequest\(\s*'([^']+)'/g)].filter(
        ([, named]) => named === pattern,
      ).length;
      expect(wrapped, file).toBe(methods.length);
      expect(wrapped, file).toBeGreaterThan(0);
    }
  });
});

describe('route patterns', () => {
  it('are exactly the pages of the app', () => {
    const pages = files('app')
      .filter((f) => /(^|\/)page\.tsx$/.test(f))
      .map(
        (f) =>
          f
            .replace(/^app/, '')
            .replace(/\/page\.tsx$/, '')
            .replace(/\/\([^)]+\)/g, '') || '/',
      );
    expect([...PAGE_ROUTES].sort()).toEqual(pages.sort());
  });

  it('never contain what was asked for', () => {
    const id = '3f2b8c1e-0a4d-4a55-9c1e-1f2a3b4c5d6e';
    expect(pageRoute(`/invoices/${id}/review`)).toBe('/invoices/[id]/review');
    expect(pageRoute('/invoices/new')).toBe('/invoices/new');
    expect(pageRoute('/')).toBe('/');
    expect(pageRoute('/Max-Mustermann')).toBe('other');
    expect(pageRoute(`/invoices/${id}/review/x`)).toBe('other');
  });
});

describe('API routes', () => {
  const SENT = 'f'.repeat(32);
  const ask = (path = '/api/x?s=secret-signature') =>
    new Request(`http://localhost${path}`, { headers: { 'x-request-id': SENT } });

  it('get their own id, in the answer, in the log and for the jobs; a sent one is ignored', async () => {
    hoisted.header = SENT;
    let inside: string | undefined;
    const GET = withRequest('/api/things/[id]', async () => {
      await Promise.resolve();
      inside = await requestId();
      return new Response('ok', { status: 202 });
    });
    const response = await GET(ask());
    expect(inside).toMatch(/^[0-9a-f]{32}$/);
    expect(inside).not.toBe(SENT);
    expect(response.headers.get('x-request-id')).toBe(inside);
    expect(lines).toMatchObject([
      {
        level: 'info',
        msg: 'request',
        trace_id: inside,
        method: 'GET',
        route: '/api/things/[id]',
        status: 202,
      },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/secret|\?/);
  });

  it('two requests at the same time keep their ids apart', async () => {
    const GET = withRequest('/api/x', async () => {
      const before = await requestId();
      await new Promise((resolve) => setTimeout(resolve, 5));
      return Response.json([before, await requestId()]);
    });
    const [a, b] = await Promise.all(
      [GET(ask()), GET(ask())].map(async (r) => (await r).json() as Promise<string[]>),
    );
    expect(a?.[0]).toBe(a?.[1]);
    expect(b?.[0]).toBe(b?.[1]);
    expect(a?.[0]).not.toBe(b?.[0]);
  });

  it('a failure is logged by its class only, thrown or answered', async () => {
    const thrown = withRequest('/api/x', () => {
      throw new TypeError('Mustermann, DE89370400440532013000');
    });
    const answer = await thrown(ask());
    expect(answer.status).toBe(500);
    expect(await answer.json()).toEqual({ error: 'internal' });
    const noted = withRequest('/api/x', () => {
      noteFailure(new RangeError('Mustermann'));
      return Promise.resolve(new Response(null, { status: 500 }));
    });
    await noted(ask());
    expect(lines).toMatchObject([
      { level: 'error', status: 500, code: 'TypeError' },
      { level: 'error', status: 500, code: 'RangeError' },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/Mustermann|DE89/);
  });

  it('a quiet route is logged only when it fails', async () => {
    const make = (status: number) =>
      withRequest('/api/x', () => Promise.resolve(new Response(null, { status })), { quiet: true });
    await make(200)(ask());
    expect(lines).toEqual([]);
    await make(503)(ask());
    expect(lines).toHaveLength(1);
  });
});

describe('pages and server actions', () => {
  it('get the id from the proxy: header for the page, header in the answer, one line without the address', () => {
    const url = 'http://localhost/login/confirm?token=geheim&email=max%40example.test';
    const response = proxy(
      Object.assign(new Request(url, { headers: { 'x-request-id': 'f'.repeat(32) } }), {
        nextUrl: new URL(url),
      }) as never,
    );
    const id = response.headers.get('x-request-id');
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(id).not.toBe('f'.repeat(32));
    // How Next.js hands changed request headers on to the page.
    expect(response.headers.get('x-middleware-request-x-request-id')).toBe(id);
    expect(lines).toMatchObject([
      { msg: 'page', trace_id: id, method: 'GET', route: '/login/confirm' },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/geheim|example/);
  });

  it('the id is only taken in the shape the proxy makes', async () => {
    hoisted.header = 'ab'.repeat(16);
    expect(await requestId()).toBe('ab'.repeat(16));
    hoisted.header = 'Mustermann';
    expect(await requestId()).toBeUndefined();
  });

  it('the proxy never touches /api (it would cut uploads at 10 MB), nor files; every page passes it', () => {
    const matcher = new RegExp(`^${config.matcher[0] ?? ''}$`);
    for (const path of [
      '/api/invoices/uploads',
      '/api/stripe/webhook',
      '/_next/static/chunks/a.js',
      '/pdfjs/pdf.worker.min.mjs',
      '/demo/baeckerei.pdf',
    ])
      expect(matcher.test(path), path).toBe(false);
    for (const route of [...PAGE_ROUTES, '/invoices/x.pdf', '/apis'])
      expect(matcher.test(route), route).toBe(true);
  });
});

describe('the audit events', () => {
  it('all have words in both languages (the dashboard and the timeline show them)', () => {
    const migrations = join(WEB, '..', '..', 'packages', 'db', 'migrations');
    const sql = readdirSync(migrations)
      .map((f) => readFileSync(join(migrations, f), 'utf8'))
      .join('\n');
    const actions = new Set(
      [...sql.matchAll(/audit_append\([^;]*?'([a-z]+\.[a-z_]+)'/g)].map((m) => m[1] ?? ''),
    );
    expect(actions.size).toBeGreaterThan(20);
    for (const action of actions)
      for (const messages of [de, en])
        expect(Object.keys(messages.invoice.audit), action).toContain(action.replace('.', '_'));
  });
});
