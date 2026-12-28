import { createHash, randomBytes } from 'node:crypto';
import { mkdir, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { INTAKE_LIMITS } from '@durchschlag/core';

// The upload stream goes to a temporary file with a hard byte cap, hashed while it streams. The whole file is never
// held in memory: one chunk at a time. One byte over the cap stops reading and deletes the partial file.
//
// The file is opened before the first read and closed before it is deleted. A createWriteStream opens in the
// background: under load the delete ran first, and the file appeared afterwards and stayed (session 8.1).

export type Received =
  | {
      readonly ok: true;
      readonly path: string;
      readonly size: number;
      readonly sha256: string;
      /** Deletes the temporary file. */
      cleanup(): Promise<void>;
    }
  | { readonly ok: false; readonly code: 'file_too_large' | 'file_empty' };

export async function receiveUpload(
  body: ReadableStream<Uint8Array> | null,
  options: { maxBytes?: number; dir?: string } = {},
): Promise<Received> {
  const maxBytes = options.maxBytes ?? INTAKE_LIMITS.maxUploadBytes;
  if (body === null) return { ok: false, code: 'file_empty' };
  const dir = options.dir ?? join(tmpdir(), 'durchschlag-uploads');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${randomBytes(16).toString('hex')}.upload`);
  const cleanup = () => rm(path, { force: true });

  const hash = createHash('sha256');
  const out = await open(path, 'wx');
  const reader = body.getReader();
  let size = 0;
  let tooLarge = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        tooLarge = true;
        await reader.cancel();
        break;
      }
      hash.update(value);
      // On a handle, writeFile continues at the current position and writes the whole chunk.
      await out.writeFile(value);
    }
    await out.close();
  } catch (error) {
    await out.close().catch(() => undefined);
    await cleanup();
    throw error;
  }
  if (tooLarge) {
    await cleanup();
    return { ok: false, code: 'file_too_large' };
  }
  if (size === 0) {
    await cleanup();
    return { ok: false, code: 'file_empty' };
  }
  return { ok: true, path, size, sha256: hash.digest('hex'), cleanup };
}

/**
 * A safe display name from the X-File-Name header (URI-encoded by the client). Shown to people only, never a path:
 * the last path segment, no control characters, at most 255 characters. Falls back to "Upload".
 */
export function displayName(header: string | null): string {
  let name: string;
  try {
    name = decodeURIComponent(header ?? '');
  } catch {
    name = '';
  }
  const last = name.split(/[/\\]/).pop() ?? '';
  let clean = '';
  for (const c of last) {
    const code = c.codePointAt(0) ?? 0;
    if (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code < 0xa0)) clean += c;
  }
  clean = clean.trim().slice(0, 255).trim();
  return clean === '' ? 'Upload' : clean;
}
