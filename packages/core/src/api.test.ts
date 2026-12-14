import { describe, expect, it } from 'vitest';

import * as api from './index.js';

// CONTRACTS FREEZE (prompt 03, ADR-0007). Later prompts may ADD exports, never remove or change these.
// Changing or removing an entry here needs an ADR that supersedes ADR-0007.
const FROZEN_VALUE_EXPORTS = [
  // result
  'ok',
  'err',
  // decimal
  'QUANTITY_SCALE',
  'PRICE_SCALE',
  'VAT_RATE_SCALE',
  'ZERO_VAT_RATE',
  'divRoundHalfAwayFromZero',
  'parseQuantity',
  'parsePrice',
  'parseVatRate',
  'formatQuantity',
  'formatPrice',
  'formatVatRate',
  // money
  'cents',
  'ZERO_CENTS',
  'parseCents',
  'formatCents',
  'formatCentsDe',
  'addCents',
  'subCents',
  'negateCents',
  'sumCents',
  'lineNetCents',
  // vat
  'VAT_CATEGORY_CODES',
  'VAT_CATEGORIES',
  'isRateAllowed',
  'vatAmountCents',
  // document types
  'DOCUMENT_TYPE_CODES',
  'DOCUMENT_TYPES',
  'isCreditNote',
  // totals
  'computeTotals',
  'lineNetAmount',
  // checks
  'RULE_IDS',
  'checkInvoice',
  'checkTotals',
  'runChecks',
  // state machine
  'INVOICE_STATES',
  'SIMPLE_EVENT_TYPES',
  'INVOICE_EVENT_TYPES',
  'TRANSITIONS',
  'transition',
  'allowedEvents',
  'isTerminal',
  'isImmutable',
  // contracts
  'isValidIsoDate',
  'CentsSchema',
  'IsoDateSchema',
  'CountryCodeSchema',
  'QuantitySchema',
  'UnitPriceSchema',
  'VatRateSchema',
  'VatCategoryCodeSchema',
  'DocumentTypeCodeSchema',
  'VatInfoSchema',
  'AddressSchema',
  'PartySchema',
  'LineAdjustmentSchema',
  'DocumentAdjustmentSchema',
  'InvoiceLineSchema',
  'VatExemptionSchema',
  'DeliverySchema',
  'PeriodSchema',
  'InvoiceSchema',
  'VatBreakdownSchema',
  'TotalsSchema',
  'InvoiceStateSchema',
  'InvoiceEventSchema',
  // package
  'PACKAGE_NAME',
] as const;

describe('public API of @durchschlag/core (frozen)', () => {
  it('still exports every frozen name', () => {
    const exported = Object.keys(api);
    const missing = FROZEN_VALUE_EXPORTS.filter((name) => !exported.includes(name));
    expect(missing).toEqual([]);
  });

  it('exports functions and schemas as callable or parseable values', () => {
    for (const name of FROZEN_VALUE_EXPORTS) {
      expect((api as Record<string, unknown>)[name], name).toBeDefined();
    }
  });

  it('keeps the closed vocabularies unchanged: states, categories, document types', () => {
    expect([...api.VAT_CATEGORY_CODES]).toEqual(['S', 'Z', 'E', 'AE', 'K', 'G', 'O']);
    expect([...api.DOCUMENT_TYPE_CODES]).toEqual(['380', '381']);
    expect(api.INVOICE_STATES).toHaveLength(11);
  });

  it('keeps every rule id that was implemented at the freeze', () => {
    const general = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 26].map(
      (n) => `BR-CO-${String(n).padStart(2, '0')}`,
    );
    const category = ['BR-S', 'BR-Z', 'BR-E', 'BR-AE', 'BR-IC', 'BR-G', 'BR-O'].flatMap((p) =>
      Array.from({ length: 10 }, (_, i) => `${p}-${String(i + 1).padStart(2, '0')}`),
    );
    const extra = ['BR-IC-11', 'BR-IC-12', 'BR-O-11', 'BR-O-12', 'BR-O-13', 'BR-O-14'];
    const frozen = [...general, ...category, ...extra];
    expect(frozen).toHaveLength(92);
    const missing = frozen.filter((id) => !(api.RULE_IDS as readonly string[]).includes(id));
    expect(missing).toEqual([]);
  });

  it('works end to end through the public entry point only', () => {
    const parsed = api.InvoiceSchema.parse({
      documentType: '380',
      issueDate: '2026-12-14',
      currency: 'EUR',
      seller: {
        name: 'Bäckerei Muster GmbH',
        address: {
          street: 'Musterstraße 1',
          postalCode: '93047',
          city: 'Regensburg',
          country: 'DE',
        },
        vatId: 'DE123456788',
      },
      buyer: {
        name: 'Café Beispiel GmbH',
        address: {
          street: 'Beispielweg 2',
          postalCode: '93049',
          city: 'Regensburg',
          country: 'DE',
        },
      },
      lines: [
        {
          id: '1',
          name: 'Roggenbrot',
          quantity: '20',
          unitCode: 'H87',
          unitPrice: '4.50',
          vat: { category: 'S', rate: '7' },
        },
      ],
    });
    const totals = api.computeTotals(parsed);
    expect(api.formatCents(totals.payable)).toBe('96.30'); // 90.00 + 7 % = 96.30
    expect(api.runChecks(parsed, totals)).toEqual([]);
  });
});
