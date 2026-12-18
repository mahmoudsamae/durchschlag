import { describe, expect, it } from 'vitest';

import { redact, REDACTED } from './redact.js';

// Redaction (ADR-0015). Every number below is a published test or example value, no real account.

describe('IBAN', () => {
  it.each([
    ['German, spaced', 'DE89 3704 0044 0532 0130 00'],
    ['German, compact', 'DE89370400440532013000'],
    ['German, lower case', 'de89 3704 0044 0532 0130 00'],
    ['German, dashes', 'DE89-3704-0044-0532-0130-00'],
    ['German, dots', 'DE89.3704.0044.0532.0130.00'],
    ['German, no-break spaces', 'DE89 3704 0044 0532 0130 00'],
    ['British', 'GB29 NWBK 6016 1331 9268 19'],
    ['French, with letter', 'FR14 2004 1010 0505 0001 3M02 606'],
    ['Austrian', 'AT61 1904 3002 3457 3201'],
    ['Swiss', 'CH93 0076 2011 6238 5295 7'],
    ['Dutch, lower case', 'nl91 abna 0417 1643 00'],
    ['Spanish', 'ES91 2100 0418 4502 0005 1332'],
    ['Italian', 'IT60 X054 2811 1010 0000 0123 456'],
  ])('%s', (_name, iban) => {
    const r = redact(`Bitte überweisen auf ${iban} bis Freitag.`);
    expect(r).toEqual({ text: `Bitte überweisen auf ${REDACTED} bis Freitag.`, count: 1 });
  });

  it('keeps the words around it and never keeps a part of the number', () => {
    const r = redact('Konto: DE89 3704 0044 0532 0130 00, BLZ folgt');
    expect(r.text).toBe(`Konto: ${REDACTED}, BLZ folgt`);
  });

  it('redacts a mistyped IBAN (no checksum needed) and several in one text', () => {
    const r = redact('DE00 1234 5678 9012 3456 78 oder GB00 ABCD 1234 5678 9012 34');
    expect(r.count).toBe(2);
    expect(r.text).toBe(`${REDACTED} oder ${REDACTED}`);
  });

  it('leaves VAT ids, invoice numbers, dates, amounts and ordinary words alone', () => {
    const text =
      'USt-IdNr. DE123456789, ATU12345678, GB123456789012; Rechnung RE-2026-12-0042 vom 14.12.2026; ' +
      'Summe 1.234.567,89 EUR; Wochenendzuschlag, Zahlungsbedingungen; PLZ 80331 München';
    expect(redact(text)).toEqual({ text, count: 0 });
  });
});

describe('BIC', () => {
  it.each([
    ['BIC: COBADEFFXXX', 'BIC: '],
    ['BIC COBADEFF', 'BIC '],
    ['bic: deutdedb', 'bic: '],
    ['SWIFT: NWBKGB2L', 'SWIFT: '],
    ['Swift-Code: BUKBGB22', 'Swift-Code: '],
    ['BIC/SWIFT NWBKGB2LXXX', 'BIC/SWIFT '],
  ])('%s', (input, prefix) => {
    const r = redact(input);
    expect(r).toEqual({ text: `${prefix}${REDACTED}`, count: 1 });
  });

  it('does not take a word for a BIC when there is no label', () => {
    expect(redact('RECHNUNG DEUTSCHE Postfach').count).toBe(0);
    expect(redact('Bitte beachten: Zahlungsziel 14 Tage').count).toBe(0);
  });
});

describe('card numbers', () => {
  it.each([
    ['4111 1111 1111 1111'],
    ['4111-1111-1111-1111'],
    ['4111111111111111'],
    ['5500 0000 0000 0004'],
    ['3782 822463 10005'],
  ])('redacts %s', (card) => {
    const r = redact(`Karte ${card} belastet`);
    expect(r.count).toBe(1);
    expect(r.text).toBe(`Karte ${REDACTED} belastet`);
  });

  it('keeps long digit strings that fail the Luhn check, such as order and tracking numbers', () => {
    const text = 'Bestellung 2026121400123456 und Sendung 4111 1111 1111 1112';
    expect(redact(text).count).toBe(0);
  });
});

describe('redact', () => {
  it('returns the input unchanged and a count of 0 for a clean text', () => {
    expect(redact('Rechnungsdatum: 14.12.2026')).toEqual({
      text: 'Rechnungsdatum: 14.12.2026',
      count: 0,
    });
  });

  it('counts across kinds and never puts a value in the result', () => {
    const r = redact('IBAN DE89 3704 0044 0532 0130 00 BIC COBADEFFXXX Karte 4111 1111 1111 1111');
    expect(r.count).toBe(3);
    expect(r.text).toBe(`IBAN ${REDACTED} BIC ${REDACTED} Karte ${REDACTED}`);
  });
});
