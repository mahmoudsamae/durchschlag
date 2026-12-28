import { DEMO_LIMITS, INTAKE_LIMITS } from '@durchschlag/core';
import { releaseDemoUpload, takeDemoSlot } from '@durchschlag/db';

import { inTenant, type Member } from '../auth/context';
import type { DemoUploadCode } from './limits';

// What a visitor of the demo may upload (ADR-0006): fewer and smaller files, on the same routes as every company. The
// place is taken before the first byte is read, so parallel uploads cannot pass the limit together. A file that is
// refused gives its place back; one that was stored, or may have been, keeps it.

type Outcome = { readonly ok: true } | { readonly ok: false; readonly code: string };
type Refused<Code> = { readonly ok: false; readonly code: Code };

/** Runs `accept` with the byte limit of this member. `declared`: the Content-Length, when the browser sent one. */
export async function limitUpload<T extends Outcome>(
  member: Member,
  declared: string | null,
  accept: (maxBytes: number) => Promise<T>,
): Promise<T | Refused<DemoUploadCode | 'file_too_large'>> {
  const demo = member.kind === 'demo';
  const maxBytes = demo ? DEMO_LIMITS.uploadMaxBytes : INTAKE_LIMITS.maxUploadBytes;
  const tooLarge = { ok: false, code: demo ? 'demo_too_large' : 'file_too_large' } as const;
  if (declared !== null && Number(declared) > maxBytes) return tooLarge;
  if (!demo) return accept(maxBytes);

  if (!(await inTenant(member, (tx) => takeDemoSlot(tx, 'upload')))) {
    return { ok: false, code: 'demo_limit' };
  }
  const result = await accept(maxBytes);
  if (result.ok) return result;
  await inTenant(member, releaseDemoUpload);
  return result.code === 'file_too_large' ? tooLarge : result;
}

export const uploadStatus = (code: string): 413 | 422 | 429 =>
  code === 'demo_limit' ? 429 : code.endsWith('_too_large') ? 413 : 422;
