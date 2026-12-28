'use server';

import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';

import type { RememberResult } from '../../../../lib/intake/template';
import { FAKE_PIPELINE_COOKIE, fakeOutcome, fakePipelineOn } from '../../../../lib/pipeline/mode';
import { draftXml, type DraftXmlResult } from '../../../../lib/review/server';
import { validateDraft, type ValidationResult } from '../../../../lib/review/validate';

// Server actions of the review fixtures. Each repeats the lock of the page: an action can be called without it.

function guard(): void {
  if (!fakePipelineOn(process.env)) notFound();
}

export async function xrayFixture(id: string, form: unknown): Promise<DraftXmlResult> {
  guard();
  return draftXml(id, form);
}

/** Always the fake pipeline: without a chosen outcome it answers like services that are down. */
export async function checkFixture(id: string, form: unknown): Promise<ValidationResult> {
  guard();
  const cookie = (await cookies()).get(FAKE_PIPELINE_COOKIE)?.value;
  return validateDraft(id, form, fakeOutcome(process.env, cookie) ?? 'down');
}

/** A fixture has no upload, so there is no layout to remember. */
export async function rememberFixture(): Promise<RememberResult> {
  guard();
  return Promise.resolve({ status: 'unavailable' });
}
