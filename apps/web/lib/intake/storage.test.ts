import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { createLocalStorage, isStorageKey, keyPath, originalKey, reviewPdfKey } from './storage';

const dir = mkdtempSync(join(tmpdir(), 'durchschlag-storage-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
const T = '11111111-1111-4111-8111-111111111111';
const SHA = 'a'.repeat(64);
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

describe('storage keys', () => {
  it('accepts exactly <tenant>/<sha256> and its .pdf rendition', () => {
    expect(isStorageKey(originalKey(T, SHA))).toBe(true);
    expect(isStorageKey(`${T}/${SHA}.pdf`)).toBe(true);
    expect(reviewPdfKey(`${T}/${SHA}`, 'application/pdf')).toBe(`${T}/${SHA}`);
    expect(reviewPdfKey(`${T}/${SHA}`, DOCX)).toBe(`${T}/${SHA}.pdf`);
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

describe('local disk storage', () => {
  it('is write-once: the second put of a key keeps the first file', async () => {
    const root = join(dir, 'store');
    const storage = createLocalStorage(root, () => '/x');
    const key = originalKey(T, SHA);
    writeFileSync(join(dir, 'one'), 'first');
    writeFileSync(join(dir, 'two'), 'second');
    expect(await storage.put(key, join(dir, 'one'))).toEqual({ created: true });
    expect(await storage.put(key, join(dir, 'two'))).toEqual({ created: false });
    expect(readFileSync(keyPath(root, key), 'utf8')).toBe('first');
    const chunks: Buffer[] = [];
    for await (const c of storage.getStream(key) as AsyncIterable<Buffer>) chunks.push(c);
    expect(Buffer.concat(chunks).toString()).toBe('first');
  });
});
