import { describe, expect, it } from 'vitest';

import type { IncomingInvoice } from './incoming.js';
import { type IncomingContext, incomingIbans, incomingWarnings } from './incoming-warnings.js';

const A = 'DE89370400440532013000';
const B = 'DE02120300000000202051';

const invoice = (
  ibans: readonly string[],
  change: { payeeName?: string; buyer?: { name: string; vatId: string | null } } = {},
): IncomingInvoice =>
  ({
    accounts: ibans.map((iban) => ({ iban, bic: null, holder: null })),
    seller: { name: 'Mehlwerk Nord GmbH' },
    buyer: change.buyer ?? { name: 'Bäckerei Muster GmbH', vatId: 'DE123456788' },
    payeeName: change.payeeName ?? null,
  }) as IncomingInvoice;

const context = (change: Partial<IncomingContext> = {}): IncomingContext => ({
  previousCount: 3,
  lastIbans: A,
  trustedIbans: A,
  sameNumber: false,
  company: { name: 'Bäckerei Muster GmbH', vatId: 'DE123456788' },
  extraAttachments: 0,
  ...change,
});

const codes = (i: IncomingInvoice, c: IncomingContext) => incomingWarnings(i, c).map((w) => w.code);

describe('profile', () => {
  const of = (profile: string | null) => codes({ ...invoice([A]), profile }, context());

  it.each([
    'urn:factur-x.eu:1p0:minimum',
    'urn:factur-x.eu:1p0:basicwl',
    'urn:zugferd.de:2p0:minimum',
    'urn:zugferd.de:2p0:basicwl',
  ])('warns that %s is not a full e-invoice', (profile) => {
    expect(of(profile)).toEqual(['profile_incomplete']);
  });

  it.each([
    'urn:cen.eu:en16931:2017',
    'urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:basic',
    'urn:cen.eu:en16931:2017#conformant#urn:factur-x.eu:1p0:extended',
    null,
  ])('says nothing for %s', (profile) => {
    expect(of(profile)).toEqual([]);
  });
});

describe('bank details', () => {
  it('says nothing about a known account, however it is written', () => {
    expect(codes(invoice(['de89 3704 0044 0532 0130 00']), context())).toEqual([]);
    expect(codes(invoice([A]), context({ lastIbans: `${B} ${A}`, trustedIbans: A }))).toEqual([]);
  });

  it('warns about another account and names both', () => {
    expect(incomingWarnings(invoice([B]), context())).toEqual([
      { code: 'bank_changed', detail: { previous: A, current: B } },
    ]);
  });

  it('keeps warning on the second invoice with the new account', () => {
    expect(codes(invoice([B]), context({ lastIbans: B, trustedIbans: A }))).toEqual([
      'bank_changed',
    ]);
  });

  it('warns when the account goes back after a confirmed change', () => {
    expect(codes(invoice([A]), context({ lastIbans: B, trustedIbans: B }))).toEqual([
      'bank_changed',
    ]);
  });

  it('warns when an account is added beside the known one', () => {
    expect(codes(invoice([A, B]), context())).toEqual(['bank_changed']);
  });

  it('has nothing to compare for a first invoice, and says that it is one', () => {
    const first = context({ previousCount: 0, lastIbans: null, trustedIbans: null });
    expect(codes(invoice([B]), first)).toEqual(['first_from_seller']);
  });

  it('flags a checksum that does not add up', () => {
    expect(codes(invoice(['DE89370400440532013001']), context())).toEqual([
      'bank_changed',
      'iban_invalid',
    ]);
    expect(incomingIbans(invoice([]))).toBeNull();
  });
});

describe('buyer, payee and attachments', () => {
  it('warns when the buyer is not this company, by name and by VAT identifier', () => {
    const other = invoice([A], { buyer: { name: 'Café Beispiel GmbH', vatId: 'DE987654328' } });
    expect(codes(other, context())).toEqual(['buyer_name_differs', 'buyer_vat_differs']);
    const noVat = invoice([A], { buyer: { name: 'BAECKEREI MUSTER GmbH.', vatId: null } });
    expect(codes(noVat, context())).toEqual([]);
    expect(codes(other, context({ company: null }))).toEqual([]);
  });

  it('warns about another payee, a repeated number and further XML files', () => {
    expect(
      codes(
        invoice([A], { payeeName: 'Inkasso Beispiel AG' }),
        context({ sameNumber: true, extraAttachments: 1 }),
      ),
    ).toEqual(['possible_duplicate', 'payee_differs', 'extra_attachments']);
  });
});
