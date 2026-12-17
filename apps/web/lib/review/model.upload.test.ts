import { ExtractionResultSchema } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { DEMO_TENANT_MASTER } from '../intake/review';
import type { ReviewSubject } from './demo';
import { confidences, evaluate, formFromDemo } from './model';
import { draftInvoiceFor } from './server';

// An uploaded invoice (ADR-0013): no draft yet, an EMPTY extraction and no printed totals (manual entry, Tier 4).
// The review model must open it with empty fields and refuse to build an invoice until the reviewer typed one.
const upload: ReviewSubject = {
  id: '11111111-1111-4111-8111-111111111111',
  regime: 'standard',
  pdf: '/api/files/x',
  master: DEMO_TENANT_MASTER,
  exemptions: [],
  printed: {
    lineTotal: null,
    taxExclusive: null,
    taxTotal: null,
    taxInclusive: null,
    payable: null,
  },
  extraction: ExtractionResultSchema.parse({ lines: [] }),
  upload: { displayName: 'Rechnung.docx' },
};

describe('review model for an upload', () => {
  it('opens with empty fields and no confidences', () => {
    const form = formFromDemo(upload);
    expect(form.buyer.name).toBe('');
    expect(Object.values(form.printed).every((v) => v === null)).toBe(true);
    expect(confidences(upload)).toEqual({});
  });

  it('builds no invoice from the empty form, and the server refuses it as incomplete or invalid', () => {
    const form = formFromDemo(upload);
    expect(evaluate(form, upload).invoice).toBeUndefined();
    const draft = draftInvoiceFor(upload, form);
    expect(draft.ok).toBe(false);
  });

  it('an unresolved subject is refused (the browser can never supply one)', () => {
    expect(draftInvoiceFor(undefined, formFromDemo(upload))).toEqual({
      ok: false,
      reason: 'unknown-demo',
    });
  });
});
