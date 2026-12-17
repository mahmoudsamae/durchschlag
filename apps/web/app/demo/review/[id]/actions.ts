'use server';

import { cookies } from 'next/headers';

import {
  assertPipelineConfig,
  FAKE_PIPELINE_COOKIE,
  FAKE_PIPELINE_ENV,
  fakeOutcome,
} from '../../../../lib/pipeline/mode';
import { resolveReviewSubject } from '../../../../lib/intake/review';
import { rememberTemplateFor, type RememberResult } from '../../../../lib/intake/template';
import { draftXmlFor, type DraftXmlResult } from '../../../../lib/review/server';
import { validateDraftFor, type ValidationResult } from '../../../../lib/review/validate';

// Server actions of the review screen. Everything they receive is untrusted: the id is resolved on the server (a demo,
// or an upload of the request's tenant), lib/review/server.ts validates the form with zod and rebuilds the invoice
// from the subject's own master data.

/** The EN 16931 XML of the current draft, for the X-ray. Local only: no external service is called. */
export async function xrayXml(demoId: string, form: unknown): Promise<DraftXmlResult> {
  return draftXmlFor(await resolveReviewSubject(demoId), form);
}

/** "Prüfen": the real pipeline (or, in browser tests only, the fake one; see lib/pipeline/mode.ts). */
export async function checkDraft(demoId: string, form: unknown): Promise<ValidationResult> {
  assertPipelineConfig(process.env);
  // The cookie is not even read unless the server was started with the seam switched on.
  const cookie =
    process.env[FAKE_PIPELINE_ENV] === '1'
      ? (await cookies()).get(FAKE_PIPELINE_COOKIE)?.value
      : undefined;
  return validateDraftFor(
    await resolveReviewSubject(demoId),
    form,
    fakeOutcome(process.env, cookie),
  );
}

/**
 * "Als Vorlage merken": remembers the layout of a confirmed upload for this tenant (ADR-0014). Only for uploads of
 * the request's tenant; the form is validated on the server like every other action.
 */
export async function rememberTemplate(demoId: string, form: unknown): Promise<RememberResult> {
  return rememberTemplateFor(await resolveReviewSubject(demoId), form);
}
