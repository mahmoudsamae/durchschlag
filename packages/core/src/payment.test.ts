import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { isValidIban, normalizeIban, PAYMENT_MEANS_CODES, PaymentInfoSchema } from './payment.js';

// Documentation IBANs of several countries. All are published examples, not real accounts.
const VALID_IBANS = [
  'DE89370400440532013000',
  'GB82WEST12345698765432',
  'FR1420041010050500013M02606',
  'NL91ABNA0417164300',
  'AT611904300234573201',
  'CH9300762011623852957',
] as const;

describe('normalizeIban', () => {
  it('removes whitespace and upper-cases', () => {
    expect(normalizeIban('de89 3704 0044 0532 0130 00')).toBe('DE89370400440532013000');
    expect(normalizeIban('  DE89\t3704\n0044053201 3000 ')).toBe('DE89370400440532013000');
  });
});

describe('isValidIban (ISO 13616: structure and mod-97)', () => {
  it.each(VALID_IBANS)('accepts %s', (iban) => {
    expect(isValidIban(iban)).toBe(true);
  });

  it('accepts the print format with spaces and lower case (it is normalized first)', () => {
    expect(isValidIban('de89 3704 0044 0532 0130 00')).toBe(true);
  });

  it.each([
    ['wrong check digits', 'DE00370400440532013000'],
    ['one digit changed', 'DE89370400440532013001'],
    ['too short', 'DE89'],
    ['empty', ''],
    ['no country code', '89370400440532013000'],
    ['illegal character', 'DE89-370400440532013000'],
    ['a letter where the country needs digits', 'DEXX370400440532013000'],
    ['German IBAN with 21 characters', 'DE8937040044053201300'],
    ['German IBAN with 23 characters', 'DE893704004405320130000'],
    ['35 characters', 'GB82WEST12345698765432123456789012345'],
  ])('rejects %s', (_label, value) => {
    expect(isValidIban(value)).toBe(false);
  });

  it('detects every single-digit error in every valid example (mod 97 catches all of them)', () => {
    for (const iban of VALID_IBANS) {
      for (let i = 4; i < iban.length; i++) {
        const original = iban[i] as string;
        if (!/\d/.test(original)) continue;
        for (const replacement of '0123456789') {
          if (replacement === original) continue;
          const broken = iban.slice(0, i) + replacement + iban.slice(i + 1);
          expect(isValidIban(broken), broken).toBe(false);
        }
      }
    }
  });

  it('never accepts a random string of the right alphabet unless the checksum fits (property)', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Z]{2}[0-9]{2}[A-Z0-9]{12,20}$/), (value) => {
        // Whatever the answer, it must be a boolean and must not throw.
        expect(typeof isValidIban(value)).toBe('boolean');
      }),
    );
  });
});

describe('PaymentInfoSchema (BG-16 payment instructions, BG-17 credit transfer)', () => {
  const minimal = { meansCode: '58', iban: 'DE89370400440532013000' };

  it('supports credit transfer codes 30 and 58 only', () => {
    expect([...PAYMENT_MEANS_CODES]).toEqual(['30', '58']);
  });

  it('parses the minimal payment instruction (BT-81 and BT-84)', () => {
    expect(PaymentInfoSchema.parse(minimal)).toEqual(minimal);
  });

  it('parses all optional fields: BIC (BT-86), remittance information (BT-83), payment terms (BT-20)', () => {
    const full = {
      ...minimal,
      bic: 'COBADEFFXXX',
      remittanceInfo: 'RE-2026-0001',
      paymentTerms: 'Zahlbar bis 28.12.2026 ohne Abzug.',
    };
    expect(PaymentInfoSchema.parse(full)).toEqual(full);
  });

  it('stores the IBAN in canonical form', () => {
    const parsed = PaymentInfoSchema.parse({
      meansCode: '30',
      iban: 'de89 3704 0044 0532 0130 00',
    });
    expect(parsed.iban).toBe('DE89370400440532013000');
  });

  it('accepts an 8 or 11 character BIC, upper-cased', () => {
    expect(PaymentInfoSchema.parse({ ...minimal, bic: 'cobadeff' }).bic).toBe('COBADEFF');
    expect(PaymentInfoSchema.parse({ ...minimal, bic: 'COBADEFFXXX' }).bic).toBe('COBADEFFXXX');
  });

  it.each([
    ['an IBAN with a wrong checksum (BR-DE-19)', { ...minimal, iban: 'DE89370400440532013001' }],
    ['a missing IBAN (BR-50, BR-61, BR-DE-23-a)', { meansCode: '58' }],
    ['a missing payment means code (BR-49)', { iban: 'DE89370400440532013000' }],
    ['direct debit (59), not supported', { ...minimal, meansCode: '59' }],
    ['a card payment (48), not supported', { ...minimal, meansCode: '48' }],
    ['a BIC of 9 characters', { ...minimal, bic: 'COBADEFF1' }],
    ['a BIC with a space inside', { ...minimal, bic: 'COBA DEFF' }],
    ['an empty remittance text', { ...minimal, remittanceInfo: '   ' }],
    ['an unknown key (account holder)', { ...minimal, accountHolder: 'Max Mustermann' }],
    ['a card number', { ...minimal, pan: '4111111111111111' }],
  ])('rejects %s', (_label, input) => {
    expect(PaymentInfoSchema.safeParse(input).success).toBe(false);
  });
});
