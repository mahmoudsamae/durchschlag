import { describe, expect, it } from 'vitest';

import { checkFormat } from './format-checks.js';
import { fixture, SELLER_CONTACT, variant } from './test-support/fixtures.js';

const ids = (...args: Parameters<typeof checkFormat>) => checkFormat(...args).map((f) => f.ruleId);
const contact = { sellerContact: SELLER_CONTACT };

describe('checkFormat', () => {
  it('passes the fixtures in their formats', () => {
    expect(ids(fixture('spike-mixed-vat'), 'xrechnung', contact)).toEqual([]);
    expect(ids(fixture('spike-mixed-vat'), 'zugferd', {})).toEqual([]);
  });

  it('BR-02: a draft without a number cannot become an e-invoice, in either format', () => {
    const draft = variant('spike-mixed-vat', (d) => {
      delete d.number;
    });
    expect(ids(draft, 'zugferd', {})).toEqual(['BR-02']);
    expect(ids(draft, 'xrechnung', contact)).toEqual(['BR-02']);
  });

  it('XRechnung only: BR-DE-2 (seller contact), BR-DE-15 (buyer reference)', () => {
    const noRef = variant('spike-mixed-vat', (d) => {
      delete d.buyerReference;
    });
    expect(ids(noRef, 'xrechnung', {})).toEqual(['BR-DE-15', 'BR-DE-2']);
    expect(ids(noRef, 'zugferd', {})).toEqual([]);
  });

  it('XRechnung only: a deliver-to country needs city and post code (BR-DE-10, BR-DE-11)', () => {
    expect(ids(fixture('intra-eu-k'), 'xrechnung', contact)).toEqual(['BR-DE-10', 'BR-DE-11']);
    expect(ids(fixture('intra-eu-k'), 'zugferd', {})).toEqual([]);
  });

  it('DS-381-REF: a credit note must name the invoice it corrects', () => {
    const noRef = variant('credit-note-381', (d) => {
      delete d.precedingInvoice;
    });
    expect(ids(noRef, 'zugferd', {})).toEqual(['DS-381-REF']);
    expect(ids(fixture('credit-note-381'), 'zugferd', {})).toEqual([]);
  });

  it('DS-381-SIGN: a credit note with negative amounts is refused; a negative 380 is not', () => {
    const negate = (d: Parameters<Parameters<typeof variant>[1]>[0]) => {
      d.lines = d.lines.map((l) => ({ ...l, quantity: `-${l.quantity}` }));
      d.allowances = (d.allowances ?? []).map((a) => ({ ...a, amount: -a.amount }));
    };
    expect(ids(variant('credit-note-381', negate), 'zugferd', {})).toEqual(['DS-381-SIGN']);
    const negative380 = variant('credit-note-381', (d) => {
      negate(d);
      d.documentType = '380';
    });
    expect(ids(negative380, 'zugferd', {})).toEqual([]);
  });
});
