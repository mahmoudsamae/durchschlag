import { buildInvoice, computeTotals, formatCents, InvoiceDraftSchema } from '@durchschlag/core';
import { DEMO_MASTER_DATA } from '@durchschlag/db';
import { describe, expect, it } from 'vitest';

import type { ReviewSubject } from '../review/demo';
import { evaluate, formFromDemo } from '../review/model';
import { extractionFromDraft, regimeOfDraft } from './subject';

// A saved draft (a correction, a copy of a cancelled invoice, a draft opened again) must come back out of the review
// form as the same draft: otherwise confirming a correction would quietly change it (ADR-0017).

const DRAFT = InvoiceDraftSchema.parse({
  documentType: '381',
  issueDate: '2026-12-18',
  dueDate: undefined,
  buyerReference: 'K-1042',
  delivery: { date: '2026-11-30' },
  note: 'Vielen Dank für Ihren Auftrag.',
  precedingInvoice: { number: 'RE-2026-0007', issueDate: '2026-12-01' },
  buyer: {
    name: 'Café Beispiel GmbH',
    vatId: 'DE987654328',
    email: 'kasse@beispiel.example',
    address: { street: 'Beispielweg 2', postalCode: '93049', city: 'Regensburg', country: 'DE' },
  },
  lines: [
    {
      id: '1',
      name: 'Roggenbrot 1 kg',
      quantity: '20',
      unitCode: 'H87',
      unitPrice: '4.50',
      vat: { category: 'S', rate: '7' },
    },
    {
      id: '2',
      name: 'Lieferung',
      quantity: '1',
      unitCode: 'C62',
      unitPrice: '10.00',
      vat: { category: 'S', rate: '19' },
    },
  ],
  allowances: [{ amount: 500, reason: 'Treuerabatt', vat: { category: 'S', rate: '7' } }],
  charges: [{ amount: 250, reason: 'Verpackung', vat: { category: 'S', rate: '19' } }],
});

function subjectOf(draft: typeof DRAFT): ReviewSubject {
  const totals = computeTotals(buildInvoice(draft, DEMO_MASTER_DATA));
  return {
    id: 'x',
    regime: regimeOfDraft(draft),
    pdf: '',
    master: DEMO_MASTER_DATA,
    exemptions: draft.exemptions,
    printed: {
      lineTotal: formatCents(totals.lineTotal),
      taxExclusive: formatCents(totals.taxExclusive),
      taxTotal: formatCents(totals.taxTotal),
      taxInclusive: formatCents(totals.taxInclusive),
      payable: formatCents(totals.payable),
    },
    extraction: extractionFromDraft(draft),
    tenant: { lastIssueDate: null },
    carry: {
      ...(draft.precedingInvoice ? { precedingInvoice: draft.precedingInvoice } : {}),
      ...(draft.note ? { note: draft.note } : {}),
      ...(draft.period ? { period: draft.period } : {}),
    },
  };
}

describe('a saved draft round-trips through the review form', () => {
  it('gives back the same draft, with the reference to the original and the note', () => {
    const subject = subjectOf(DRAFT);
    const evaluation = evaluate(formFromDemo(subject), subject);
    expect(evaluation.problems).toEqual([]);
    const invoice = evaluation.invoice;
    expect(invoice).toBeDefined();
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- what a draft omits
    const { seller, payment, number, currency, ...rest } = invoice as NonNullable<typeof invoice>;
    expect(InvoiceDraftSchema.parse(JSON.parse(JSON.stringify(rest)))).toEqual(DRAFT);
  });

  it('and the amounts stay positive: a 381 is not turned back into a debit', () => {
    const subject = subjectOf(DRAFT);
    const evaluation = evaluate(formFromDemo(subject), subject);
    expect(evaluation.totals?.payable).toBeGreaterThan(0);
    expect(evaluation.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('knows the regime of a copied draft from its categories', () => {
    expect(regimeOfDraft(DRAFT)).toBe('standard');
    const reverse = InvoiceDraftSchema.parse({
      ...DRAFT,
      allowances: [],
      charges: [],
      lines: [{ ...DRAFT.lines[0], vat: { category: 'AE', rate: '0' } }],
      exemptions: [{ category: 'AE', text: 'Steuerschuldnerschaft des Leistungsempfängers' }],
    });
    expect(regimeOfDraft(reverse)).toBe('reverse-charge');
  });
});
