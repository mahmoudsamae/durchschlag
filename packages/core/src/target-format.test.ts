import { describe, expect, it } from 'vitest';

import { isLeitwegId, wantsXrechnung, xrechnungOffer } from './target-format.js';

describe('Leitweg-ID', () => {
  it.each(['04011000-1234512345-06', '991-01234-10', '99-12', ' 04011000-1234512345-06 '])(
    'recognises %s',
    (value) => {
      expect(isLeitwegId(value)).toBe(true);
    },
  );
  it.each(['K-1042', 'CAFE-BEISPIEL-EK-01', '', '1-12', '04011000-1234512345', undefined])(
    'does not take %s for one',
    (value) => {
      expect(isLeitwegId(value)).toBe(false);
    },
  );
});

describe('the offer of XRechnung', () => {
  const offer = (buyerReference?: string, buyerEmail?: string) =>
    xrechnungOffer({ buyerReference, buyerEmail });

  it('is required for a Leitweg-ID, even before the email is there (the format checks name what is missing)', () => {
    expect(offer('04011000-1234512345-06', undefined)).toBe('required');
    expect(offer('04011000-1234512345-06', 'einkauf@amt.example')).toBe('required');
  });

  it('is offered with a reference and an email, unavailable without one of them', () => {
    expect(offer('K-1042', 'einkauf@cafe.example')).toBe('offered');
    expect(offer('K-1042', undefined)).toBe('unavailable');
    expect(offer(undefined, 'einkauf@cafe.example')).toBe('unavailable');
    expect(offer('K-1042', '  ')).toBe('unavailable');
  });

  it('is decided by the offer first, then by the reviewer', () => {
    expect(wantsXrechnung('required', false)).toBe(true);
    expect(wantsXrechnung('offered', true)).toBe(true);
    expect(wantsXrechnung('offered', false)).toBe(false);
    expect(wantsXrechnung('unavailable', true)).toBe(false);
  });
});
