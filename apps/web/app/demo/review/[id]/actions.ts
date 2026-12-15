'use server';

import { draftXml, type DraftXmlResult } from '../../../../lib/review/server';

// Server actions of the review screen. Everything they receive is untrusted: lib/review/server.ts validates it with
// zod and rebuilds the invoice from the demo's own master data.

/** The EN 16931 XML of the current draft, for the X-ray. Local only: no external service is called. */
export async function xrayXml(demoId: string, form: unknown): Promise<DraftXmlResult> {
  return draftXml(demoId, form);
}
