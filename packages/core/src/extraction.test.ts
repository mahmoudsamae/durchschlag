/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into arrays under noUncheckedIndexedAccess; a missing element fails the test anyway */
import { describe, expect, it } from 'vitest';

import { ExtractionResultSchema } from './extraction.js';
import { clone } from './test-fixtures.js';

type Json = Record<string, unknown>;
const child = (o: Json, key: string): Json => o[key] as Json;
const item = (o: Json, key: string, index: number): Json => (o[key] as Json[])[index]!;

const f = <T>(value: T, confidence = 0.9) => ({ value, confidence });

/** A plausible, harmless model answer. */
const valid = (): Json => ({
  documentType: f('380'),
  buyer: {
    name: f('Café Beispiel GmbH'),
    street: f('Beispielweg 2'),
    postalCode: f('93049'),
    city: f('Regensburg'),
    country: f('DE'),
    vatId: f('DE987654328', 0.6),
  },
  issueDate: f('2026-12-14'),
  dueDate: f('2026-12-28'),
  deliveryDate: f('2026-12-12', 0.7),
  buyerReference: f('CAFE-BEISPIEL-EK-01'),
  note: f('Vielen Dank.'),
  lines: [
    {
      name: f('Roggenbrot 1 kg'),
      quantity: f('20'),
      unitCode: f('H87'),
      unitPrice: f('4.50'),
      vatRate: f('7'),
    },
    { name: f('Buttercroissant'), quantity: f('50', 0.5), unitPrice: f('1.20') },
  ],
  allowances: [{ reason: f('Mengenrabatt'), amount: f('5.00'), vatRate: f('7') }],
  charges: [],
});

const IBAN = 'DE89370400440532013000';

describe('ExtractionResultSchema: what the AI may return (ADR-0001)', () => {
  it('accepts a complete answer with a confidence for every field', () => {
    const r = ExtractionResultSchema.safeParse(valid());
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.lines).toHaveLength(2);
      expect(r.data.lines[1]!.quantity!.confidence).toBe(0.5);
      expect(r.data.buyer!.vatId!.value).toBe('DE987654328');
    }
  });

  it('accepts a sparse answer: whatever the model could not read is simply absent', () => {
    const r = ExtractionResultSchema.safeParse({ lines: [{ name: f('Etwas') }] });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.allowances).toEqual([]);
      expect(r.data.charges).toEqual([]);
    }
  });

  it('accepts an answer without any lines (the pipeline then escalates)', () => {
    expect(ExtractionResultSchema.safeParse({ lines: [] }).success).toBe(true);
  });

  describe('rejects injected payment and seller fields, at every level', () => {
    const injections: ReadonlyArray<readonly [string, (d: Json) => void]> = [
      [
        'top-level iban',
        (d) => {
          d['iban'] = IBAN;
        },
      ],
      [
        'top-level bic',
        (d) => {
          d['bic'] = 'COBADEFFXXX';
        },
      ],
      [
        'top-level account',
        (d) => {
          d['account'] = '0532013000';
        },
      ],
      [
        'top-level seller',
        (d) => {
          d['seller'] = { name: 'Betrüger GmbH', iban: 'DE00' };
        },
      ],
      [
        'top-level payee',
        (d) => {
          d['payee'] = { iban: IBAN };
        },
      ],
      [
        'top-level payment',
        (d) => {
          d['payment'] = { meansCode: '58', iban: IBAN };
        },
      ],
      [
        'seller identity as a field wrapper',
        (d) => {
          d['seller'] = f('Betrüger GmbH');
        },
      ],
      [
        'iban inside buyer',
        (d) => {
          child(d, 'buyer')['iban'] = f(IBAN);
        },
      ],
      [
        'seller inside buyer',
        (d) => {
          child(d, 'buyer')['seller'] = { name: 'x' };
        },
      ],
      [
        'payee inside buyer',
        (d) => {
          child(d, 'buyer')['payee'] = f('x');
        },
      ],
      [
        'iban inside a line',
        (d) => {
          item(d, 'lines', 0)['iban'] = f(IBAN);
        },
      ],
      [
        'payee inside a line',
        (d) => {
          item(d, 'lines', 1)['payee'] = { iban: 'x' };
        },
      ],
      [
        'iban inside an allowance',
        (d) => {
          item(d, 'allowances', 0)['iban'] = f(IBAN);
        },
      ],
      [
        'bank details inside a field wrapper',
        (d) => {
          child(child(d, 'buyer'), 'name')['iban'] = IBAN;
        },
      ],
      [
        'bank details next to value and confidence of a date',
        (d) => {
          child(d, 'issueDate')['bic'] = 'COBADEFFXXX';
        },
      ],
    ];

    it.each(injections)('%s', (_label, inject) => {
      const answer = clone(valid());
      inject(answer);
      expect(ExtractionResultSchema.safeParse(answer).success).toBe(false);
    });

    it('rejects a "__proto__" key that arrives through JSON.parse', () => {
      const answer = JSON.parse(JSON.stringify(valid())) as Json;
      const hostile = JSON.parse('{"__proto__": {"iban": "DE89370400440532013000"}}') as object;
      Object.defineProperty(answer, '__proto__', {
        value: hostile,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      expect(Object.keys(answer)).toContain('__proto__');
      expect(ExtractionResultSchema.safeParse(answer).success).toBe(false);
    });

    it('the unmodified answer passes, so every rejection above is caused by the injected key alone', () => {
      expect(ExtractionResultSchema.safeParse(clone(valid())).success).toBe(true);
    });
  });

  describe('confidence is required for every extracted field and lies between 0 and 1', () => {
    it.each([0, 1, 0.5])('accepts %s', (confidence) => {
      const a = valid();
      a['issueDate'] = f('2026-12-14', confidence);
      expect(ExtractionResultSchema.safeParse(a).success).toBe(true);
    });

    it.each([
      ['negative', -0.1],
      ['above one', 1.01],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
    ])('rejects %s', (_label, confidence) => {
      const a = valid();
      a['issueDate'] = f('2026-12-14', confidence);
      expect(ExtractionResultSchema.safeParse(a).success).toBe(false);
    });

    it('rejects a confidence given as text', () => {
      const a = valid();
      a['issueDate'] = { value: '2026-12-14', confidence: '0.9' };
      expect(ExtractionResultSchema.safeParse(a).success).toBe(false);
    });

    it('rejects a field without confidence, and a bare value', () => {
      const a = valid();
      a['issueDate'] = { value: '2026-12-14' };
      expect(ExtractionResultSchema.safeParse(a).success).toBe(false);
      a['issueDate'] = '2026-12-14';
      expect(ExtractionResultSchema.safeParse(a).success).toBe(false);
    });
  });

  describe('values are checked like in the invoice contract', () => {
    const bad: ReadonlyArray<readonly [string, (d: Json) => void]> = [
      [
        'an impossible date',
        (d) => {
          d['issueDate'] = f('2026-02-30');
        },
      ],
      [
        'an unknown document type',
        (d) => {
          d['documentType'] = f('384');
        },
      ],
      [
        'a quantity with 5 decimals',
        (d) => {
          item(d, 'lines', 0)['quantity'] = f('1.23456');
        },
      ],
      [
        'a price in exponent notation',
        (d) => {
          item(d, 'lines', 0)['unitPrice'] = f('1e3');
        },
      ],
      [
        'a negative VAT rate',
        (d) => {
          item(d, 'lines', 0)['vatRate'] = f('-7');
        },
      ],
      [
        'an allowance amount with 3 decimals',
        (d) => {
          item(d, 'allowances', 0)['amount'] = f('5.001');
        },
      ],
      [
        'a lower-case country',
        (d) => {
          child(d, 'buyer')['country'] = f('de');
        },
      ],
      [
        'lines that are not a list',
        (d) => {
          d['lines'] = 'Roggenbrot';
        },
      ],
      [
        'no lines key at all',
        (d) => {
          delete d['lines'];
        },
      ],
    ];

    it.each(bad)('rejects %s', (_label, mutate) => {
      const answer = clone(valid());
      mutate(answer);
      expect(ExtractionResultSchema.safeParse(answer).success).toBe(false);
    });

    it('bounds the number of lines', () => {
      const many = { lines: Array.from({ length: 1001 }, () => ({ name: f('x') })) };
      expect(ExtractionResultSchema.safeParse(many).success).toBe(false);
    });
  });
});
