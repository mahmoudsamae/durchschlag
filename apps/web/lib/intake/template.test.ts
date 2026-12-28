import { ExtractionResultSchema } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { DEMO_MASTER_DATA } from '@durchschlag/db';
import type { ReviewSubject } from '../review/demo';
import { draftInvoiceFor } from '../review/server';
import { formFromDemo } from '../review/model';
import { confirmedExtraction, rememberTemplateFor } from './template';

// "Als Vorlage merken" without a database: the confirmed invoice as learning input, and the refusals.
const field = (value: string) => ({ value, confidence: 0.9 });
const upload: ReviewSubject = {
  id: '11111111-1111-4111-8111-111111111111',
  regime: 'standard',
  pdf: '/api/invoices/files/x',
  master: DEMO_MASTER_DATA,
  exemptions: [],
  printed: {
    lineTotal: null,
    taxExclusive: null,
    taxTotal: null,
    taxInclusive: null,
    payable: null,
  },
  extraction: ExtractionResultSchema.parse({
    issueDate: field('2026-12-14'),
    buyer: {
      name: field('Café Beispiel GmbH'),
      street: field('Beispielweg 2'),
      postalCode: field('93049'),
      city: field('Regensburg'),
      country: field('DE'),
    },
    lines: [
      {
        name: field('Roggenbrot'),
        quantity: field('20'),
        unitPrice: field('4.50'),
        vatRate: field('7'),
      },
    ],
  }),
  upload: { displayName: 'Rechnung.docx' },
  provenance: { tier: 'rules', fields: { issueDate: 'rule' }, canRemember: true },
};

/** Each refusal comes before any query. */
const noDatabase = () => Promise.reject(new Error('no query expected'));

describe('template learning input', () => {
  it('is the confirmed invoice as values only, with no seller or payment data', () => {
    const draft = draftInvoiceFor(upload, formFromDemo(upload));
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    const confirmed = confirmedExtraction(draft.invoice);
    expect(confirmed.issueDate).toEqual({ value: '2026-12-14', confidence: 1 });
    expect(confirmed.lines[0]?.unitPrice?.value).toBe('4.50');
    const text = JSON.stringify(confirmed);
    expect(text).not.toContain(DEMO_MASTER_DATA.payment.iban);
    expect(text).not.toContain(DEMO_MASTER_DATA.seller.name);
  });

  it('is refused for demos, for layouts without a fingerprint and for an incomplete form', async () => {
    const demoLike = Object.fromEntries(
      Object.entries(upload).filter(([key]) => key !== 'upload' && key !== 'provenance'),
    ) as unknown as ReviewSubject;
    expect(await rememberTemplateFor(demoLike, formFromDemo(upload), noDatabase)).toEqual({
      status: 'unavailable',
    });
    expect(
      await rememberTemplateFor(
        { ...upload, provenance: { tier: 'manual', fields: {}, canRemember: false } },
        {},
        noDatabase,
      ),
    ).toEqual({ status: 'unavailable' });
    expect(await rememberTemplateFor(upload, { nonsense: true }, noDatabase)).toEqual({
      status: 'incomplete',
    });
  });
});
