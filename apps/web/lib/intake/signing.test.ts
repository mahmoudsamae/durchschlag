import { describe, expect, it } from 'vitest';

import { fileUrl, fileUrlSecret, signFileToken, verifyFileToken } from './signing';

// Signed file URLs: tampered, expired or another tenant's token is refused (security T2).
const SECRET = 'test-only-secret-0123456789abcdef0123456789';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const DOC = '33333333-3333-4333-8333-333333333333';
const NOW = 1_800_000_000;

const token = signFileToken(SECRET, { tenantId: A, documentId: DOC }, NOW, 300);
const check = (
  t: { documentId: string; expires: string | null; signature: string | null },
  tenant = A,
  now = NOW,
  secret = SECRET,
) => verifyFileToken(secret, tenant, t, now);
const plain = { documentId: DOC, expires: String(token.expires), signature: token.signature };

describe('file URL tokens', () => {
  it('a fresh token for the same tenant and document is accepted', () => {
    expect(check(plain)).toEqual({ ok: true });
    expect(fileUrl(token)).toBe(`/api/files/${DOC}?e=${String(NOW + 300)}&s=${token.signature}`);
  });

  it('tampered: another document, a later expiry, a changed signature', () => {
    expect(check({ ...plain, documentId: '44444444-4444-4444-8444-444444444444' })).toEqual({
      ok: false,
      reason: 'signature',
    });
    expect(check({ ...plain, expires: String(NOW + 9999) })).toEqual({
      ok: false,
      reason: 'signature',
    });
    const flipped = (token.signature.startsWith('A') ? 'B' : 'A') + token.signature.slice(1);
    expect(check({ ...plain, signature: flipped })).toEqual({ ok: false, reason: 'signature' });
  });

  it('expired: refused at and after the expiry second', () => {
    expect(check(plain, A, NOW + 300)).toEqual({ ok: false, reason: 'expired' });
  });

  it("another tenant: a token made for tenant A does not open tenant B's request", () => {
    expect(check(plain, B)).toEqual({ ok: false, reason: 'signature' });
  });

  it('another secret, or a malformed token', () => {
    expect(check(plain, A, NOW, `${SECRET}x`)).toEqual({ ok: false, reason: 'signature' });
    expect(check({ ...plain, signature: null })).toEqual({ ok: false, reason: 'malformed' });
    expect(check({ ...plain, expires: '1e9' })).toEqual({ ok: false, reason: 'malformed' });
    expect(check({ ...plain, documentId: '../etc' })).toEqual({ ok: false, reason: 'malformed' });
  });

  it('refuses a missing or short secret and names the key, not the value', () => {
    expect(() => fileUrlSecret({})).toThrow(/FILE_URL_SECRET/);
    expect(() => fileUrlSecret({ FILE_URL_SECRET: 'short' })).toThrow(/at least 32/);
  });
});

describe('token scope (ADR-0017)', () => {
  const artifact = signFileToken(SECRET, { tenantId: A, documentId: DOC }, NOW, 300, 'artifact');
  const asCheck = (scope: 'file' | 'artifact', t = artifact) =>
    verifyFileToken(
      SECRET,
      A,
      { documentId: t.documentId, expires: String(t.expires), signature: t.signature },
      NOW + 1,
      scope,
    );

  it('a token opens only what it was made for', () => {
    expect(asCheck('artifact')).toEqual({ ok: true });
    expect(asCheck('file')).toEqual({ ok: false, reason: 'signature' });
    expect(asCheck('artifact', token)).toEqual({ ok: false, reason: 'signature' }); // a review-PDF token
  });

  it('an export token opens neither a review PDF nor an artifact', () => {
    const exported = signFileToken(SECRET, { tenantId: A, documentId: DOC }, NOW, 300, 'export');
    const tokenOf = (t: typeof exported) => ({
      documentId: t.documentId,
      expires: String(t.expires),
      signature: t.signature,
    });
    expect(verifyFileToken(SECRET, A, tokenOf(exported), NOW + 1, 'export')).toEqual({ ok: true });
    expect(verifyFileToken(SECRET, A, tokenOf(exported), NOW + 1, 'artifact')).toEqual({
      ok: false,
      reason: 'signature',
    });
    expect(verifyFileToken(SECRET, A, tokenOf(artifact), NOW + 1, 'export')).toEqual({
      ok: false,
      reason: 'signature',
    });
  });

  it('the review-PDF token of version 1 still verifies, and URLs take the route they are made for', () => {
    expect(asCheck('file', token)).toEqual({ ok: true });
    expect(fileUrl(artifact, '/api/invoices/artifacts')).toBe(
      `/api/invoices/artifacts/${DOC}?e=${String(NOW + 300)}&s=${artifact.signature}`,
    );
  });
});
