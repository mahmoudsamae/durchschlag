import { ExtractionResultSchema } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { DEMO_MASTER_DATA } from '@durchschlag/db';
import type { ReviewSubject } from './demo';
import { confidences, evaluate, formFromDemo, notOnOriginal } from './model';
import { draftInvoiceFor } from './server';

// An uploaded invoice (ADR-0013): no draft yet, an EMPTY extraction and no printed totals (manual entry, Tier 4).
// The review model must open it with empty fields and refuse to build an invoice until the reviewer typed one.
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

// Printed totals of a read upload (ADR-0014). The "laut Original" column compares the original with our calculation;
// it is never filled from our own numbers, or the check would pass against itself.
describe('printed totals the original does not print', () => {
  const field = (value: string) => ({ value, confidence: 0.9 });
  const read: ReviewSubject = {
    ...upload,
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
    // Printed on the original: net, VAT and gross. Not printed: a separate line total and an amount due.
    printed: {
      lineTotal: null,
      taxExclusive: '90.00',
      taxTotal: '6.30',
      taxInclusive: '96.30',
      payable: null,
    },
    provenance: { tier: 'rules', fields: {}, canRemember: true },
  };

  it('are optional, stay empty (never our own value) and the form is complete without them', () => {
    const form = formFromDemo(read);
    expect(form.printed.lineTotal).toBeNull();
    expect(form.printed.payable).toBeNull();
    expect(notOnOriginal(read, 'lineTotal')).toBe(true);
    expect(notOnOriginal(read, 'taxExclusive')).toBe(false);
    const result = evaluate(form, read);
    expect(result.problems).toEqual([]);
    expect(result.invoice).toBeDefined();
    expect(result.mismatches).toEqual([]);
  });

  it('a printed total that differs from ours is still reported, with both values', () => {
    const differing: ReviewSubject = {
      ...read,
      printed: { ...read.printed, taxInclusive: '99.99' },
    };
    const result = evaluate(formFromDemo(differing), differing);
    expect(result.mismatches).toEqual([{ key: 'taxInclusive', printed: 9999, computed: 9630 }]);
  });

  it('a printed total that was read but then deleted is required again', () => {
    const form = formFromDemo(read);
    const result = evaluate({ ...form, printed: { ...form.printed, taxExclusive: null } }, read);
    expect(result.problems).toContainEqual({ path: 'printed.taxExclusive', problem: 'amount' });
  });

  it('when nothing could be read (scan, tier manual), every printed total stays required: we cannot know', () => {
    const scan: ReviewSubject = {
      ...read,
      provenance: { tier: 'manual', fields: {}, canRemember: false },
    };
    expect(notOnOriginal(scan, 'lineTotal')).toBe(false);
    const result = evaluate(formFromDemo(scan), scan);
    expect(result.problems).toContainEqual({ path: 'printed.lineTotal', problem: 'amount' });
  });

  it('demos print every total and are unchanged', () => {
    const demoLike = Object.fromEntries(
      Object.entries(read).filter(([key]) => key !== 'provenance'),
    ) as unknown as ReviewSubject;
    expect(notOnOriginal(demoLike, 'payable')).toBe(false);
  });
});
