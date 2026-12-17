import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { createWorkerStorage, FileTooLargeError, isStorageKey, keyPath } from './storage.js';

// The same key cases as apps/web/lib/intake/storage.test.ts: both copies of the key rules must agree.
const dir = mkdtempSync(join(tmpdir(), 'durchschlag-wstorage-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
const T = '11111111-1111-4111-8111-111111111111';
const SHA = 'a'.repeat(64);

describe('storage keys', () => {
  it('accepts exactly <tenant>/<sha256> and its .pdf rendition', () => {
    expect(isStorageKey(`${T}/${SHA}`)).toBe(true);
    expect(isStorageKey(`${T}/${SHA}.pdf`)).toBe(true);
  });

  it.each([
    `../${SHA}`,
    `${T}/../${SHA}`,
    `/${T}/${SHA}`,
    `${T}\\${SHA}`,
    `${T}/${SHA}.exe`,
    `${T}/${SHA.toUpperCase()}`,
  ])('refuses %s', (key) => {
    expect(isStorageKey(key)).toBe(false);
    expect(() => keyPath(dir, key)).toThrow(TypeError);
  });
});

describe('worker storage', () => {
  it('write-once, read back, null when missing, refuses an oversized file', async () => {
    const storage = createWorkerStorage(dir);
    const key = `${T}/${SHA}.pdf`;
    expect(await storage.read(key, 100)).toBeNull();
    expect(await storage.write(key, Buffer.from('first'))).toEqual({ created: true });
    expect(await storage.write(key, Buffer.from('second'))).toEqual({ created: false });
    expect(Buffer.from((await storage.read(key, 100)) ?? []).toString()).toBe('first');
    await expect(storage.read(key, 2)).rejects.toThrow(FileTooLargeError);
  });
});
