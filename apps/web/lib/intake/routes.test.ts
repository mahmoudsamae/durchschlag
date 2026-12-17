import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET as getFile } from '../../app/api/files/[documentId]/route';
import { GET as getStatus } from '../../app/api/uploads/[documentId]/route';
import { POST as upload } from '../../app/api/uploads/route';
import { assertUploadConfig } from './config';
import { requestTenant } from './server';
import { fileUrl, signFileToken } from './signing';

// The route handlers without a database: the flag, the size pre-check, cross-site refusal and the token check all
// answer before any query. The database paths are in service.db.test.ts.
const DOC = '33333333-3333-4333-8333-333333333333';
const OTHER_TENANT = '22222222-2222-4222-8222-222222222222';
const SECRET = 'test-only-secret-0123456789abcdef0123456789';
const params = () => ({ params: Promise.resolve({ documentId: DOC }) });

afterEach(() => {
  vi.unstubAllEnvs();
});
const on = () => {
  vi.stubEnv('DURCHSCHLAG_UPLOADS', '1');
  vi.stubEnv('DEPLOY_ENV', '');
  vi.stubEnv('FILE_URL_SECRET', SECRET);
};
const post = (headers: Record<string, string> = {}) =>
  upload(new Request('http://localhost/api/uploads', { method: 'POST', body: 'x', headers }));
const now = () => Math.floor(Date.now() / 1000);
const fetchFile = (url: string) => getFile(new Request(`http://localhost${url}`), params());
const demoUrl = (issuedAt: number, tenantId = requestTenant().tenantId) =>
  fileUrl(signFileToken(SECRET, { tenantId, documentId: DOC }, issuedAt));

describe('feature flag', () => {
  it('off: every intake route answers 404', async () => {
    vi.stubEnv('DURCHSCHLAG_UPLOADS', '');
    expect((await post()).status).toBe(404);
    expect((await getStatus(new Request('http://localhost/'), params())).status).toBe(404);
    expect((await fetchFile(`/api/files/${DOC}`)).status).toBe(404);
  });

  it('on with DEPLOY_ENV=production: still 404, and the server refuses to start', async () => {
    on();
    vi.stubEnv('DEPLOY_ENV', 'production');
    expect((await post()).status).toBe(404);
    expect(() => {
      assertUploadConfig(process.env);
    }).toThrow(/not allowed/);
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

describe('upload route', () => {
  it('refuses a declared size above 10 MB before reading the body', async () => {
    on();
    const r = await post({ 'content-length': String(10 * 1024 * 1024 + 1) });
    expect(r.status).toBe(413);
    expect(await r.json()).toEqual({ error: 'file_too_large' });
  });

  it('refuses a cross-site request', async () => {
    on();
    expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });
});

describe('files route: signed URLs', () => {
  it('tampered signature: 403', async () => {
    on();
    const tampered = demoUrl(now()).replace(/s=[\w-]+$/, `s=${'A'.repeat(43)}`);
    expect((await fetchFile(tampered)).status).toBe(403);
  });

  it('expired: 403', async () => {
    on();
    expect((await fetchFile(demoUrl(now() - 600))).status).toBe(403);
  });

  it('made for another tenant: 403', async () => {
    on();
    expect((await fetchFile(demoUrl(now(), OTHER_TENANT))).status).toBe(403);
  });

  it('no token: 403', async () => {
    on();
    expect((await fetchFile(`/api/files/${DOC}`)).status).toBe(403);
  });
});
