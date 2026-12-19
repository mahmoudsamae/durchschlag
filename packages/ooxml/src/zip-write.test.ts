import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { EXPORT_ZIP_LIMITS, inspectZipFile } from './zip-read.js';
import { buildZip, writeZipFile } from './zip-write.js';

const dir = mkdtempSync(join(tmpdir(), 'durchschlag-zip-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('shared ZIP writer', () => {
  it('round-trips through the same safe reader as uploads', async () => {
    const path = join(dir, 'export.zip');
    await writeZipFile(path, [
      { name: 'index.csv', data: 'a;b\n' },
      { name: 'RE-2026-0001.pdf', data: Buffer.from('%PDF-fake') },
    ]);
    const members = await inspectZipFile(path, EXPORT_ZIP_LIMITS);
    expect(members.map((m) => m.name)).toEqual(['index.csv', 'RE-2026-0001.pdf']);
    expect(members[0]?.bytes.toString('utf8')).toBe('a;b\n');
  });

  it('buildZip stays deterministic', () => {
    const a = buildZip([{ name: 'a.txt', data: 'x' }]);
    const b = buildZip([{ name: 'a.txt', data: 'x' }]);
    expect(a.equals(b)).toBe(true);
  });
});
