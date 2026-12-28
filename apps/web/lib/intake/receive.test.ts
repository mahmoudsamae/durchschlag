import { createHash } from 'node:crypto';
import type * as FsPromises from 'node:fs/promises';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

import { displayName, receiveUpload } from './receive';

// Every open is slow, as on a busy disk: a file that is deleted before it is open would appear afterwards and stay.
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof FsPromises>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return real.open(...args);
    },
  };
});

const dir = mkdtempSync(join(tmpdir(), 'durchschlag-receive-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A stream of `chunks` chunks of `size` bytes; counts how many chunks were pulled. */
function stream(chunks: number, size: number) {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled === chunks) {
        controller.close();
        return;
      }
      pulled++;
      controller.enqueue(new Uint8Array(size).fill(pulled));
    },
  });
  return { body, pulled: () => pulled };
}

describe('receiveUpload', () => {
  it('streams to a temporary file and hashes while streaming', async () => {
    const r = await receiveUpload(stream(3, 1000).body, { dir });
    if (!r.ok) throw new Error('rejected');
    const bytes = readFileSync(r.path);
    expect(r.size).toBe(3000);
    expect(r.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    await r.cleanup();
    expect(existsSync(r.path)).toBe(false);
  });

  it('oversized upload: stops one chunk after the cap and leaves no file behind', async () => {
    const { body, pulled } = stream(100, 1000);
    expect(await receiveUpload(body, { dir, maxBytes: 2500 })).toEqual({
      ok: false,
      code: 'file_too_large',
    });
    expect(pulled()).toBeLessThanOrEqual(4);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a connection that breaks leaves no file behind', async () => {
    let chunks = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks += 1;
        if (chunks > 2) controller.error(new Error('connection lost'));
        else controller.enqueue(new Uint8Array(1000));
      },
    });
    await expect(receiveUpload(body, { dir })).rejects.toThrow('connection lost');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('an empty or missing body', async () => {
    expect(await receiveUpload(null, { dir })).toEqual({ ok: false, code: 'file_empty' });
    expect(await receiveUpload(stream(0, 1).body, { dir })).toEqual({
      ok: false,
      code: 'file_empty',
    });
  });
});

describe('displayName', () => {
  it.each([
    [encodeURIComponent('Rechnung März.docx'), 'Rechnung März.docx'],
    [encodeURIComponent('C:\\Users\\x\\..\\Rechnung.pdf'), 'Rechnung.pdf'],
    [encodeURIComponent('../../etc/passwd'), 'passwd'],
    [encodeURIComponent('a\u0000b\u202Fc\u0085d.pdf'), 'ab\u202Fcd.pdf'],
    ['%E0%A4%A', 'Upload'],
    [null, 'Upload'],
    [encodeURIComponent('   '), 'Upload'],
  ])('%s -> %s', (header, expected) => {
    expect(displayName(header)).toBe(expected);
  });

  it('is at most 255 characters', () => {
    expect(displayName('x'.repeat(400))).toHaveLength(255);
  });
});
