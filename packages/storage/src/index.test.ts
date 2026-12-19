import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  artifactKey,
  createLocalStorage,
  exportKey,
  FileTooLargeError,
  isStorageKey,
  keyPath,
  originalKey,
  reviewPdfKey,
} from './index.js';

const dir = mkdtempSync(join(tmpdir(), 'durchschlag-storage-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
const T = '11111111-1111-4111-8111-111111111111';
const SHA = 'a'.repeat(64);
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

describe('storage keys', () => {
  it('accepts exactly the upload, its PDF rendition and the final artifacts', () => {
    expect(isStorageKey(originalKey(T, SHA))).toBe(true);
    expect(isStorageKey(`${T}/${SHA}.pdf`)).toBe(true);
    expect(isStorageKey(artifactKey(T, SHA, 'xml'))).toBe(true);
    expect(isStorageKey(artifactKey(T, SHA, 'pdf'))).toBe(true);
    expect(isStorageKey(exportKey(T, SHA, 'zip'))).toBe(true);
    expect(isStorageKey(exportKey(T, SHA, 'csv'))).toBe(true);
    expect(reviewPdfKey(`${T}/${SHA}`, 'application/pdf')).toBe(`${T}/${SHA}`);
    expect(reviewPdfKey(`${T}/${SHA}`, DOCX)).toBe(`${T}/${SHA}.pdf`);
  });

  it.each([
    `../${SHA}`,
    `${T}/../${SHA}`,
    `/${T}/${SHA}`,
    `${T}\\${SHA}`,
    `${T}/${SHA}.exe`,
    `${T}/${SHA}.xml`, // an XML is only ever an artifact
    `${T}/artifacts/${SHA}`,
    `${T}/artifacts/${SHA}.exe`,
    `${T}/artifacts/../${SHA}.xml`,
    `${T}/other/${SHA}.xml`,
    `${T}/${SHA.toUpperCase()}`,
  ])('refuses %s', (key) => {
    expect(isStorageKey(key)).toBe(false);
    expect(() => keyPath(dir, key)).toThrow(TypeError);
  });
});

describe('local disk storage', () => {
  it('put is write-once: the second put of a key keeps the first file', async () => {
    const root = join(dir, 'put');
    const storage = createLocalStorage(root);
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

  it('write is write-once, read returns null when missing and refuses an oversized file', async () => {
    const storage = createLocalStorage(join(dir, 'write'));
    const key = artifactKey(T, SHA, 'xml');
    expect(await storage.read(key, 100)).toBeNull();
    expect(await storage.write(key, Buffer.from('first'))).toEqual({ created: true });
    expect(await storage.write(key, Buffer.from('second'))).toEqual({ created: false });
    expect(Buffer.from((await storage.read(key, 100)) ?? []).toString()).toBe('first');
    await expect(storage.read(key, 2)).rejects.toThrow(FileTooLargeError);
  });

  it('leaves no temp file behind', async () => {
    const root = join(dir, 'clean');
    const storage = createLocalStorage(root);
    await storage.write(artifactKey(T, SHA, 'pdf'), Buffer.from('x'));
    await storage.write(artifactKey(T, SHA, 'pdf'), Buffer.from('y'));
    expect(readdirSync(join(root, T, 'artifacts'))).toEqual([`${SHA}.pdf`]);
  });
});
