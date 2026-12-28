import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POST as receive } from '../../app/api/incoming/uploads/route';
import { GET as getFile } from '../../app/api/invoices/files/[documentId]/route';
import { GET as getStatus } from '../../app/api/invoices/uploads/[documentId]/route';
import { POST as upload } from '../../app/api/invoices/uploads/route';
import { TEST_KEYS } from '../demo/turnstile';
import { assertUploadConfig, uploadsEnabled } from './config';
import { fileUrl, signFileToken } from './signing';

// The route handlers without a database: the flag, who may upload in production, the size pre-check, cross-site
// refusal and the token check all answer before any query. The database paths are in the *.db.test.ts files.

const DOC = '33333333-3333-4333-8333-333333333333';
const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '22222222-2222-4222-8222-222222222222';
const SECRET = 'test-only-secret-0123456789abcdef0123456789';

const session = vi.hoisted((): { kind: 'user' | 'demo' } => ({ kind: 'user' }));
vi.mock('../auth/context', () => ({
  authorize: () =>
    Promise.resolve({ ok: true, member: { tenantId: TENANT, userId: DOC, kind: session.kind } }),
  inTenant: () => Promise.reject(new Error('no query expected')),
}));

const params = () => ({ params: Promise.resolve({ documentId: DOC }) });
beforeEach(() => {
  session.kind = 'user';
});
afterEach(() => {
  vi.unstubAllEnvs();
});
const on = () => {
  vi.stubEnv('DURCHSCHLAG_UPLOADS', '1');
  vi.stubEnv('DEPLOY_ENV', '');
  vi.stubEnv('FILE_URL_SECRET', SECRET);
};
const realKeys = () => {
  vi.stubEnv('TURNSTILE_SITE_KEY', '0x4AAAAAAAsite');
  vi.stubEnv('TURNSTILE_SECRET_KEY', '0x4AAAAAAAsecret');
  vi.stubEnv('APP_BASE_URL', 'https://demo.example.test');
};
const tooLarge = { 'content-length': String(10 * 1024 * 1024 + 1) };
const post = (handler: typeof upload, headers: Record<string, string> = {}) =>
  handler(new Request('http://localhost/api', { method: 'POST', body: 'x', headers }));
const now = () => Math.floor(Date.now() / 1000);
const fetchFile = (url: string) => getFile(new Request(`http://localhost${url}`), params());
const signed = (issuedAt: number, tenantId = TENANT) =>
  fileUrl(signFileToken(SECRET, { tenantId, documentId: DOC }, issuedAt), '/api/invoices/files');

describe('feature flag', () => {
  it('off: every intake route answers 404', async () => {
    vi.stubEnv('DURCHSCHLAG_UPLOADS', '');
    expect((await post(upload)).status).toBe(404);
    expect((await post(receive)).status).toBe(404);
    expect((await getStatus(new Request('http://localhost/'), params())).status).toBe(404);
    expect((await fetchFile(signed(now()))).status).toBe(404);
  });

  it.each([
    ['upload', upload],
    ['receive', receive],
  ])('production, %s: a real company gets 404, also with real Turnstile keys', async (_, route) => {
    on();
    vi.stubEnv('DEPLOY_ENV', 'production');
    realKeys();
    expect((await post(route, tooLarge)).status).toBe(404);
    // The same request from a sandbox gets past the lock, to the size check.
    session.kind = 'demo';
    expect((await post(route, tooLarge)).status).toBe(413);
  });

  it('production: a sandbox may upload only while real Turnstile keys guard the start', () => {
    const env = { DURCHSCHLAG_UPLOADS: '1', DEPLOY_ENV: 'production' };
    expect(uploadsEnabled(env, 'demo')).toBe(false);
    const test = {
      TURNSTILE_SITE_KEY: TEST_KEYS.sitePasses,
      TURNSTILE_SECRET_KEY: TEST_KEYS.secretPasses,
    };
    expect(uploadsEnabled({ ...env, ...test }, 'demo')).toBe(false);
  });

  it('on without FILE_URL_SECRET: the server refuses to start', () => {
    expect(() => {
      assertUploadConfig({ DURCHSCHLAG_UPLOADS: '1' });
    }).toThrow(/FILE_URL_SECRET/);
    expect(() => {
      assertUploadConfig({});
    }).not.toThrow();
  });
});

describe('upload routes', () => {
  it('refuse a declared size above 10 MB before reading the body', async () => {
    on();
    for (const route of [upload, receive]) {
      const r = await post(route, tooLarge);
      expect(r.status).toBe(413);
      expect(await r.json()).toEqual({ error: 'file_too_large' });
    }
  });

  it('refuse a cross-site request', async () => {
    on();
    for (const route of [upload, receive]) {
      expect((await post(route, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    }
  });
});

describe('files route: signed URLs', () => {
  it.each([
    ['tampered signature', () => signed(now()).replace(/s=[\w-]+$/, `s=${'A'.repeat(43)}`)],
    ['expired', () => signed(now() - 600)],
    ['made for another tenant', () => signed(now(), OTHER_TENANT)],
    ['no token', () => `/api/invoices/files/${DOC}`],
  ])('%s: 403', async (_, url) => {
    on();
    expect((await fetchFile(url())).status).toBe(403);
  });
});
