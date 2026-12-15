'use server';

import { cookies } from 'next/headers';

import {
  assertPipelineConfig,
  FAKE_PIPELINE_COOKIE,
  FAKE_PIPELINE_ENV,
  fakeOutcome,
} from '../../../../lib/pipeline/mode';
import { draftXml, type DraftXmlResult } from '../../../../lib/review/server';
import { validateDraft, type ValidationResult } from '../../../../lib/review/validate';

// Server actions of the review screen. Everything they receive is untrusted: lib/review/server.ts validates it with
// zod and rebuilds the invoice from the demo's own master data.

/** The EN 16931 XML of the current draft, for the X-ray. Local only: no external service is called. */
export async function xrayXml(demoId: string, form: unknown): Promise<DraftXmlResult> {
  return draftXml(demoId, form);
}

/** "Prüfen": the real pipeline (or, in browser tests only, the fake one; see lib/pipeline/mode.ts). */
export async function checkDraft(demoId: string, form: unknown): Promise<ValidationResult> {
  assertPipelineConfig(process.env);
  // The cookie is not even read unless the server was started with the seam switched on.
  const cookie =
    process.env[FAKE_PIPELINE_ENV] === '1'
      ? (await cookies()).get(FAKE_PIPELINE_COOKIE)?.value
      : undefined;
  return validateDraft(demoId, form, fakeOutcome(process.env, cookie));
}
