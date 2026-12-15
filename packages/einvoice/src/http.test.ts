import { describe, expect, it } from 'vitest';

import { type FetchFn, isRetryable, request } from './http.js';

const statuses = (...codes: number[]) => {
  const calls: number[] = [];
  const fetch: FetchFn = () => {
    const status = codes[calls.length] ?? 200;
    calls.push(status);
    return Promise.resolve(new Response(`body ${String(status)}`, { status }));
  };
  return { fetch, calls };
};

const noSleep = () => {
  const delays: number[] = [];
  return { sleep: (ms: number) => (delays.push(ms), Promise.resolve()), delays };
};

describe('request: retries', () => {
  it.each([429, 500, 502, 503, 504])('retries %i and succeeds on a later attempt', async (code) => {
    const { fetch, calls } = statuses(code, 200);
    const { sleep } = noSleep();
    const r = await request('svc', 'http://x', { method: 'GET' }, { fetch, sleep });
    expect(calls).toEqual([code, 200]);
    expect(r.ok && r.value.status).toBe(200);
    expect(r.ok && r.value.attempts).toBe(2);
  });

  it.each([400, 401, 404, 406, 413, 415, 422])(
    'does not retry %i: it is an answer',
    async (code) => {
      const { fetch, calls } = statuses(code, 200);
      const r = await request(
        'svc',
        'http://x',
        { method: 'GET' },
        { fetch, sleep: noSleep().sleep },
      );
      expect(calls).toEqual([code]);
      expect(r.ok && r.value.status).toBe(code);
    },
  );

  it('backs off exponentially with bounded jitter', async () => {
    const { fetch } = statuses(503, 503, 503, 503);
    const { sleep, delays } = noSleep();
    const r = await request(
      'svc',
      'http://x',
      { method: 'GET' },
      { fetch, sleep, attempts: 4, backoffMs: 100, random: () => 1 },
    );
    expect(delays).toEqual([125, 250, 500]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatchObject({ code: 'retries-exhausted', status: 503, attempts: 4 });
    }
    const zeroJitter = noSleep();
    await request(
      'svc',
      'http://x',
      { method: 'GET' },
      {
        fetch: statuses(429, 429, 429).fetch,
        sleep: zeroJitter.sleep,
        backoffMs: 100,
        random: () => 0,
      },
    );
    expect(zeroJitter.delays).toEqual([100, 200]);
  });

  it('does not retry a network error or a timeout', async () => {
    let calls = 0;
    const r = await request(
      'svc',
      'http://x',
      { method: 'GET' },
      {
        fetch: () => {
          calls += 1;
          return Promise.reject(new TypeError('fetch failed'));
        },
        sleep: noSleep().sleep,
      },
    );
    expect(calls).toBe(1);
    expect(!r.ok && r.error.code).toBe('network');
  });

  it('classifies retryable statuses', () => {
    expect([429, 500, 503, 599].every(isRetryable)).toBe(true);
    expect([200, 400, 404, 406, 499].some(isRetryable)).toBe(false);
  });
});

describe('request: limits', () => {
  it('times out a slow service', async () => {
    const r = await request(
      'svc',
      'http://x',
      { method: 'GET' },
      {
        timeoutMs: 20,
        fetch: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              reject(init.signal?.reason as Error);
            });
          }),
      },
    );
    expect(!r.ok && r.error.code).toBe('timeout');
  });

  it('refuses a request body above the limit without sending it', async () => {
    let called = false;
    const r = await request(
      'svc',
      'http://x',
      { method: 'POST', body: new Uint8Array(11) },
      {
        maxRequestBytes: 10,
        fetch: () => {
          called = true;
          return Promise.resolve(new Response(''));
        },
      },
    );
    expect(called).toBe(false);
    expect(!r.ok && r.error.code).toBe('request-too-large');
  });

  it('measures FormData bodies by their parts', async () => {
    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(8)]), 'a');
    form.append('stages', 'xyz');
    const r = await request(
      'svc',
      'http://x',
      { method: 'POST', body: form },
      { maxRequestBytes: 10, fetch: () => Promise.resolve(new Response('')) },
    );
    expect(!r.ok && r.error.code).toBe('request-too-large');
  });

  it('stops reading a response above the limit, declared or streamed', async () => {
    const declared = await request(
      'svc',
      'http://x',
      { method: 'GET' },
      {
        maxResponseBytes: 4,
        fetch: () =>
          Promise.resolve(new Response('123456', { headers: { 'content-length': '6' } })),
      },
    );
    expect(!declared.ok && declared.error.code).toBe('response-too-large');

    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(3));
        c.enqueue(new Uint8Array(3));
        c.close();
      },
    });
    const streamed = await request(
      'svc',
      'http://x',
      { method: 'GET' },
      { maxResponseBytes: 4, fetch: () => Promise.resolve(new Response(stream)) },
    );
    expect(!streamed.ok && streamed.error.code).toBe('response-too-large');
  });

  it('returns the body when it fits', async () => {
    const r = await request(
      'svc',
      'http://x',
      { method: 'POST', body: 'abc', headers: { 'Content-Type': 'text/plain' } },
      { maxResponseBytes: 4, fetch: () => Promise.resolve(new Response('1234')) },
    );
    expect(r.ok && new TextDecoder().decode(r.value.body)).toBe('1234');
  });
});
