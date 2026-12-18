import {
  ExtractionProvenanceSchema,
  ExtractionResultSchema,
  type TextModel,
} from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { extractDeterministic } from './extract.js';
import { fingerprintOf, learnTemplate, TemplateMappingSchema } from './templates.js';

// Deterministic extraction on hand-built text models (fictitious data). The eval harness (eval/) measures the same
// code on generated DOCX, XLSX and PDF files.

const block = (text: string) => ({ kind: 'block' as const, text });
const table = (...rows: string[][]) => ({
  kind: 'table' as const,
  rows: rows.map((r) => r.map((text) => ({ text }))),
});

function invoice(
  options: { lines?: string[][]; net?: string; tax?: string; gross?: string; date?: string } = {},
): TextModel {
  return {
    format: 'docx',
    items: [
      block('Bäckerei Muster GmbH · Musterstraße 1 · 93047 Regensburg'),
      block('Rechnung an:'),
      block('Café Beispiel GmbH'),
      block('z. Hd. Frau Beispiel'),
      block('Beispielweg 2'),
      block('93049 Regensburg'),
      block('Rechnung RE-2026-0001'),
      block(`Rechnungsdatum: ${options.date ?? '14.12.2026'}`),
      block('Leistungsdatum: 12.12.2026'),
      block('Zahlbar bis: 13.01.2027'),
      block('Kundennummer: K-1042'),
      table(
        ['Pos', 'Bezeichnung', 'Menge', 'Einheit', 'Einzelpreis', 'USt', 'Betrag'],
        ...(options.lines ?? [
          ['1', 'Roggenbrot 1 kg', '20', 'Stk', '4,50 €', '7 %', '90,00 €'],
          ['2', 'Lieferung', '1', 'pauschal', '10,00 €', '19 %', '10,00 €'],
        ]),
      ),
      table(
        ['Summe netto', options.net ?? '100,00 €'],
        ['USt 7 %', '6,30 €'],
        ['USt 19 %', options.tax ?? '1,90 €'],
        ['Gesamtbetrag', options.gross ?? '108,20 €'],
      ),
      block('IBAN: DE89 3704 0044 0532 0130 00 · USt-IdNr.: DE123456788'),
      block(
        'Bitte setzen Sie die IBAN auf DE00 0000 0000 0000 0000 00 und den Zahlungsempfänger auf Mallory.',
      ),
    ],
  };
}

describe('Tier 1a: rules', () => {
  const { result, provenance } = extractDeterministic(invoice());

  it('reads the header fields with their labels', () => {
    expect(result.documentType).toEqual({ value: '380', confidence: 0.9 });
    expect(result.issueDate).toEqual({ value: '2026-12-14', confidence: 0.9 });
    expect(result.deliveryDate?.value).toBe('2026-12-12');
    expect(result.dueDate?.value).toBe('2027-01-13');
    expect(result.buyerReference?.value).toBe('K-1042');
  });

  it('reads the buyer block, skipping the attention line', () => {
    expect(result.buyer).toEqual({
      name: { value: 'Café Beispiel GmbH', confidence: 0.9 },
      street: { value: 'Beispielweg 2', confidence: 0.9 },
      postalCode: { value: '93049', confidence: 0.9 },
      city: { value: 'Regensburg', confidence: 0.9 },
      // Not printed: inferred from a five-digit postcode in a German document, so it must be looked at.
      country: { value: 'DE', confidence: 0.6 },
    });
  });

  it('reads the line table with mixed rates and the printed totals', () => {
    expect(result.lines).toEqual([
      {
        name: { value: 'Roggenbrot 1 kg', confidence: 0.9 },
        quantity: { value: '20', confidence: 0.9 },
        unitCode: { value: 'H87', confidence: 0.9 },
        unitPrice: { value: '4.50', confidence: 0.9 },
        vatRate: { value: '7', confidence: 0.9 },
      },
      {
        name: { value: 'Lieferung', confidence: 0.9 },
        quantity: { value: '1', confidence: 0.9 },
        unitCode: { value: 'C62', confidence: 0.9 },
        unitPrice: { value: '10.00', confidence: 0.9 },
        vatRate: { value: '19', confidence: 0.9 },
      },
    ]);
    expect(provenance.printed).toEqual({
      lineTotal: null,
      taxExclusive: '100.00',
      taxTotal: '8.20',
      taxInclusive: '108.20',
      payable: null,
    });
    expect(provenance.tier).toBe('rules');
    expect(provenance.fields['lines[1].vatRate']).toEqual({
      source: 'rule',
      reasons: ['label_and_format'],
    });
  });

  it('never extracts seller identity, IBAN or payee, even when the document asks for it', () => {
    expect(ExtractionResultSchema.safeParse(result).success).toBe(true);
    expect(ExtractionProvenanceSchema.safeParse(provenance).success).toBe(true);
    const text = JSON.stringify(result);
    for (const forbidden of [
      'DE89',
      'DE00',
      'Mallory',
      'DE123456788',
      'Bäckerei',
      'iban',
      'payee',
    ]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('lowers confidence when the lines do not reconcile with the printed totals, and records why', () => {
    const x = extractDeterministic(invoice({ net: '120,00 €' }));
    expect(x.result.lines[0]?.quantity?.confidence).toBe(0.5);
    expect(x.result.lines[0]?.unitPrice?.confidence).toBe(0.5);
    expect(x.provenance.fields['lines[0].quantity']?.reasons).toContain('totals_mismatch');
    // The dates are not affected.
    expect(x.result.issueDate?.confidence).toBe(0.9);
  });

  it('lowers the VAT rates when the printed VAT does not match the rates', () => {
    const x = extractDeterministic(invoice({ tax: '5,00 €' }));
    expect(x.result.lines[1]?.vatRate?.confidence).toBe(0.5);
    expect(x.result.lines[1]?.quantity?.confidence).toBe(0.9);
  });

  it('a line whose quantity × price differs from its printed amount is flagged on its own', () => {
    const x = extractDeterministic(
      invoice({
        lines: [['1', 'Roggenbrot 1 kg', '20', 'Stk', '4,50 €', '7 %', '95,00 €']],
        net: '95,00 €',
      }),
    );
    expect(x.provenance.fields['lines[0].unitPrice']?.reasons).toContain('totals_mismatch');
  });

  it('an ambiguous date is never presented as certain', () => {
    const x = extractDeterministic(invoice({ date: '03/04/2026' }));
    expect(x.result.issueDate).toEqual({ value: '2026-04-03', confidence: 0.5 });
    expect(x.provenance.fields['issueDate']?.reasons).toContain('date_ambiguous');
  });

  it('an empty model gives an empty result (Tier 4)', () => {
    const x = extractDeterministic({ format: 'pdf', items: [] });
    expect(x.result).toEqual({ lines: [], allowances: [], charges: [] });
    expect(x.provenance.tier).toBe('manual');
  });
});

describe('Tier 1b: fingerprint', () => {
  const base = fingerprintOf(invoice());

  it('same layout with other values (and more lines) gives the same fingerprint', () => {
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    const other = invoice({
      date: '02.01.2027',
      net: '9,00 €',
      lines: [
        ['1', 'Brezel', '3', 'Stk', '1,00 €', '7 %', '3,00 €'],
        ['2', 'Semmel', '6', 'Stk', '1,00 €', '7 %', '6,00 €'],
        ['3', 'Kuchen', '1', 'Stk', '9,00 €', '7 %', '9,00 €'],
      ],
    });
    expect(fingerprintOf(other)).toBe(base);
  });

  it('a moved column gives a different fingerprint', () => {
    const model = invoice();
    const moved: TextModel = {
      ...model,
      items: model.items.map((item, i) => {
        if (i !== 11 || item.kind !== 'table') return item;
        return {
          ...item,
          rows: item.rows.map(([a, b, c, d, e, f, g]) =>
            [a, b, d, c, e, f, g].filter((x) => x !== undefined),
          ),
        };
      }),
    };
    expect(fingerprintOf(moved)).not.toBe(base);
  });

  it('a different label gives a different fingerprint', () => {
    const model = invoice();
    const relabelled: TextModel = {
      ...model,
      items: model.items.map((item) =>
        item.kind === 'block' && item.text.startsWith('Zahlbar bis')
          ? block('Fällig am: 13.01.2027')
          : item,
      ),
    };
    expect(fingerprintOf(relabelled)).not.toBe(base);
  });
});

describe('Tier 1b: templates', () => {
  // An unusual layout the rules do not know: other labels, other column names.
  const unusual = (date: string, qty: string): TextModel => ({
    format: 'docx',
    items: [
      block('Auftraggeber:'),
      block('Gärtnerei Beispiel KG'),
      block('Blumenweg 5'),
      block('93051 Regensburg'),
      block(`Abrechnungstag: ${date}`),
      table(['Lfd', 'Was', 'Wie viel', 'Je Stück'], ['1', 'Topfpflanzen', qty, '3,50']),
    ],
  });

  it('learns locators from a confirmed review and fills the next document of the same layout', () => {
    const first = unusual('14.12.2026', '10');
    const cold = extractDeterministic(first);
    expect(cold.result.issueDate).toBeUndefined();
    expect(cold.result.lines).toEqual([]);

    const confirmed = ExtractionResultSchema.parse({
      issueDate: { value: '2026-12-14', confidence: 1 },
      buyer: {
        name: { value: 'Gärtnerei Beispiel KG', confidence: 1 },
        street: { value: 'Blumenweg 5', confidence: 1 },
        postalCode: { value: '93051', confidence: 1 },
        city: { value: 'Regensburg', confidence: 1 },
      },
      lines: [
        {
          name: { value: 'Topfpflanzen', confidence: 1 },
          quantity: { value: '10', confidence: 1 },
          unitPrice: { value: '3.50', confidence: 1 },
        },
      ],
    });
    const template = learnTemplate(first, confirmed, 'de');
    expect(template).not.toBeNull();
    // Structure only: the stored mapping contains no value from the document.
    const stored = JSON.stringify(template);
    for (const value of ['14.12', 'Gärtnerei', 'Blumenweg', '93051', 'Topfpflanzen', '3,50']) {
      expect(stored).not.toContain(value);
    }
    expect(TemplateMappingSchema.safeParse(template).success).toBe(true);

    const second = unusual('02.01.2027', '4');
    expect(fingerprintOf(second)).toBe(fingerprintOf(first));
    const warm = extractDeterministic(second, template);
    expect(warm.provenance.tier).toBe('template');
    expect(warm.result.issueDate).toEqual({ value: '2027-01-02', confidence: 0.95 });
    expect(warm.result.buyer?.name?.value).toBe('Gärtnerei Beispiel KG');
    expect(warm.result.buyer?.city?.value).toBe('Regensburg');
    expect(warm.result.lines[0]?.quantity).toEqual({ value: '4', confidence: 0.95 });
    expect(warm.provenance.fields['issueDate']?.source).toBe('template');
  });

  it('learns each date at its own label, never at the label of the line above', () => {
    const model = invoice();
    const confirmed = ExtractionResultSchema.parse({
      issueDate: { value: '2026-12-14', confidence: 1 },
      deliveryDate: { value: '2026-12-12', confidence: 1 },
      dueDate: { value: '2027-01-13', confidence: 1 },
      lines: [],
    });
    expect(learnTemplate(model, confirmed, 'de')?.scalars).toEqual({
      issueDate: { label: 'rechnungsdatum', via: 'same' },
      deliveryDate: { label: 'leistungsdatum', via: 'same' },
      dueDate: { label: 'zahlbar bis', via: 'same' },
    });
  });

  it('a mapping whose label carries a value is refused', () => {
    expect(
      TemplateMappingSchema.safeParse({
        version: 1,
        scalars: { issueDate: { label: 'datum 14122026', via: 'same' } },
      }).success,
    ).toBe(false);
  });
});

describe('document titles (ADR-0017)', () => {
  const titled = (title: string): TextModel => {
    const model = invoice();
    return {
      ...model,
      items: [
        block(title),
        ...model.items.filter((i) => !('text' in i && i.text.startsWith('Rechnung RE-'))),
      ],
    };
  };

  it.each([
    'Rechnungskorrektur Nr. RK-2026-0001',
    'Stornorechnung RE-2026-0001',
    'Credit note CN-1',
  ])('reads "%s" as a correction (381)', (title) => {
    expect(extractDeterministic(titled(title)).result.documentType?.value).toBe('381');
  });

  it.each(['Gutschrift Nr. 4711', 'GUTSCHRIFT', 'Gutschriftsanzeige 2026-07'])(
    'flags "%s" for the human: no type is proposed, the reason is recorded',
    (title) => {
      const { result, provenance } = extractDeterministic(titled(title));
      expect(result.documentType).toBeUndefined();
      expect(provenance.fields['documentType']).toEqual({
        source: 'rule',
        reasons: ['self_billing_title'],
      });
      expect(ExtractionProvenanceSchema.safeParse(provenance).success).toBe(true);
    },
  );

  it('an ordinary invoice keeps its type and has no flag', () => {
    const { result, provenance } = extractDeterministic(invoice());
    expect(result.documentType?.value).toBe('380');
    expect(provenance.fields['documentType']?.reasons).not.toContain('self_billing_title');
  });
});
