import { describe, expect, it } from 'vitest';

import { readConfig } from './config.js';
import { errorCode, JobError } from './handlers.js';
import { PACKAGE_NAME } from './index.js';

describe('@durchschlag/worker', () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@durchschlag/worker');
  });
});

describe('configuration', () => {
  const base = { WORKER_DATABASE_URL: 'postgresql://x:secret-pw@localhost/db' };

  it('has the measured defaults: two jobs at a time, 500 ms poll, 15 second lease (ADR-0013)', () => {
    const config = readConfig(base);
    expect(config).toMatchObject({
      concurrency: 2,
      pollMs: 500,
      leaseSeconds: 15,
      noopDelayMs: 0,
      gotenbergUrl: 'http://127.0.0.1:3000',
    });
    expect(() => readConfig({ ...base, GOTENBERG_URL: 'file:///etc/passwd' })).toThrow(
      /GOTENBERG_URL/,
    );
    expect(config.workerId.length).toBeGreaterThan(0);
  });

  it('reads overrides and rejects nonsense with a message that names the key, never the value', () => {
    expect(readConfig({ ...base, WORKER_CONCURRENCY: '5', WORKER_ID: 'w1' })).toMatchObject({
      concurrency: 5,
      workerId: 'w1',
    });
    expect(() => readConfig({ ...base, WORKER_CONCURRENCY: '0' })).toThrow(/WORKER_CONCURRENCY/);
    expect(() => readConfig({ ...base, WORKER_LEASE_SECONDS: 'abc' })).toThrow(
      /WORKER_LEASE_SECONDS/,
    );
    expect(() => readConfig({})).toThrow(/WORKER_DATABASE_URL/);
    try {
      readConfig({ WORKER_DATABASE_URL: 'x', WORKER_POLL_MS: 'secret-pw' });
    } catch (error) {
      expect(String(error)).not.toContain('secret-pw');
    }
  });
});

describe('error codes', () => {
  it('uses the code of a JobError, else the class name, never the message', () => {
    expect(errorCode(new JobError('unreadable_file'))).toBe('unreadable_file');
    expect(errorCode(new TypeError('Rechnung Müller'))).toBe('TypeError');
    expect(errorCode('a string with content')).toBe('Error');
    expect(errorCode(new JobError('has spaces and Müller'))).toBe('JobError');
  });
});
