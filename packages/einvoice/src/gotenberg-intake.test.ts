import { describe, expect, it } from 'vitest';

import { convertOfficeToPdf, readPdfInfo } from './gotenberg.js';
import type { FetchFn } from './http.js';

// The intake calls of the Gotenberg client, with a fake fetch. The real service: apps/worker services tests.
const PDF = new TextEncoder().encode('%PDF-1.7\n%%EOF\n');

function recording(response: () => Response) {
  const calls: { url: string; form: FormData }[] = [];
  const fetch: FetchFn = (url, init) => {
    calls.push({ url, form: init.body as FormData });
    return Promise.resolve(response());
  };
  return { fetch, calls };
}

describe('convertOfficeToPdf', () => {
  it('posts the file under a fixed name to the LibreOffice route and returns the PDF', async () => {
    const { fetch, calls } = recording(() => new Response(PDF, { status: 200 }));
    const r = await convertOfficeToPdf(new Uint8Array([1, 2]), 'xlsx', {
      baseUrl: 'http://gotenberg:3000/',
      fetch,
    });
    expect(r).toEqual({ ok: true, value: PDF });
    expect(calls[0]?.url).toBe('http://gotenberg:3000/forms/libreoffice/convert');
    expect((calls[0]?.form.get('files') as File).name).toBe('document.xlsx');
  });

  it('a 400 (LibreOffice could not convert) is an answer, not retried', async () => {
    const { fetch, calls } = recording(() => new Response('bad', { status: 400 }));
    const r = await convertOfficeToPdf(new Uint8Array([1]), 'docx', { baseUrl: 'http://g', fetch });
    expect(r.ok).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('refuses a response that is not a PDF', async () => {
    const { fetch } = recording(() => new Response('<html>', { status: 200 }));
    const r = await convertOfficeToPdf(new Uint8Array([1]), 'docx', { baseUrl: 'http://g', fetch });
    expect(r).toMatchObject({ ok: false, error: { message: 'response is not a PDF' } });
  });

  it('an outside abort ends the call as a timeout', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch: FetchFn = (_url, init) =>
      init.signal?.aborted
        ? Promise.reject(new DOMException('aborted', 'AbortError'))
        : Promise.resolve(new Response(PDF));
    const r = await convertOfficeToPdf(new Uint8Array([1]), 'docx', {
      baseUrl: 'http://g',
      fetch,
      signal: controller.signal,
    });
    expect(r).toMatchObject({ ok: false, error: { code: 'timeout' } });
  });
});

describe('readPdfInfo', () => {
  const info = (body: unknown) => recording(() => Response.json(body)).fetch;

  it('reads pages and encryption of document.pdf', async () => {
    const r = await readPdfInfo(PDF, {
      baseUrl: 'http://g',
      fetch: info({ 'document.pdf': { pages: 3, encrypted: false, version: '1.7' } }),
    });
    expect(r).toEqual({ ok: true, value: { pages: 3, encrypted: false } });
  });

  it.each([
    ['another file name', { 'x.pdf': { pages: 1, encrypted: false } }],
    ['pages as text', { 'document.pdf': { pages: '1', encrypted: false } }],
    ['negative pages', { 'document.pdf': { pages: -1, encrypted: false } }],
    ['no encryption flag', { 'document.pdf': { pages: 1 } }],
    ['not an object', null],
  ])('refuses an unexpected shape: %s', async (_label, body) => {
    const r = await readPdfInfo(PDF, { baseUrl: 'http://g', fetch: info(body) });
    expect(r).toMatchObject({ ok: false, error: { kind: 'gotenberg-response' } });
  });
});
