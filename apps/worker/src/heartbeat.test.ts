import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { readConfig } from './config.js';
import { beat, QUEUE_SILENCE_MS } from './heartbeat.js';
import type { LogFields } from './log.js';

const SECRET = '3f2b8c1e-0a4d-4a55-9c1e-1f2a3b4c5d6e';
let server: Server;
let base = '';
let status = 200;
let hang = false;
let hits: string[] = [];
let logs: { msg: string; fields: LogFields | undefined }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    hits.push(request.url ?? '');
    if (hang) return;
    response.statusCode = status;
    if (status === 302) response.setHeader('Location', '/elsewhere');
    response.end('OK');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(() => {
  status = 200;
  hang = false;
  hits = [];
  logs = [];
});

const call = (sinceContact = 0, url = `${base}/${SECRET}`) =>
  beat({
    url,
    sinceContact: () => sinceContact,
    workerId: 'w1',
    timeoutMs: 200,
    log: (_level, msg, fields) => {
      logs.push({ msg, fields });
    },
  });

describe('the heartbeat', () => {
  it('calls the URL while the queue answers, and says nothing in the log', async () => {
    expect(await call(QUEUE_SILENCE_MS)).toBe('sent');
    expect(hits).toEqual([`/${SECRET}`]);
    expect(logs).toEqual([]);
  });

  it('goes silent when the queue is out of reach, although the process lives', async () => {
    expect(await call(QUEUE_SILENCE_MS + 1)).toBe('silent');
    expect(hits).toEqual([]);
    expect(logs[0]?.fields?.code).toBe('queue_unreachable');
  });

  it('survives an error, a redirect, a hanging and a missing server, and never logs the URL', async () => {
    status = 500;
    expect(await call()).toBe('failed');
    status = 302;
    expect(await call()).toBe('failed');
    hang = true;
    expect(await call()).toBe('failed');
    expect(await call(0, `http://127.0.0.1:1/${SECRET}`)).toBe('failed');
    expect(logs).toHaveLength(4);
    expect(hits).not.toContain('/elsewhere');
    expect(JSON.stringify(logs)).not.toContain(SECRET);
  });
});

describe('WORKER_HEARTBEAT_URL', () => {
  const read = (url: string) =>
    readConfig({ WORKER_DATABASE_URL: 'postgres://x', WORKER_HEARTBEAT_URL: url });

  it('is off when unset, and hidden from a printed config', () => {
    expect(read('').heartbeatUrl).toBeUndefined();
    const config = read(`https://hc.example.test/${SECRET}`);
    expect(config.heartbeatUrl).toBe(`https://hc.example.test/${SECRET}`);
    expect(JSON.stringify({ ...config })).not.toContain(SECRET);
  });

  it('must be https, except on this machine; the error does not quote it', () => {
    expect(read(`http://127.0.0.1:9/${SECRET}`).heartbeatUrl).toBeDefined();
    expect(read(`http://localhost:9/${SECRET}`).heartbeatUrl).toBeDefined();
    for (const bad of [
      `http://hc.example.test/${SECRET}`,
      `http://localhost.example.test/${SECRET}`,
      `ftp://127.0.0.1/${SECRET}`,
      SECRET,
    ])
      expect(() => read(bad), bad).toThrow(/^WORKER_HEARTBEAT_URL must be an https URL$/);
  });
});
