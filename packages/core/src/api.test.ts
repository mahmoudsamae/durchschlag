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
  'PrecedingInvoiceSchema',
  'InvoiceSchema',
  'VatBreakdownSchema',
  'TotalsSchema',
  'InvoiceStateSchema',
  'InvoiceEventSchema',
  // payment (prompt 03b)
  'PAYMENT_MEANS_CODES',
  'normalizeIban',
  'isValidIban',
  'IbanSchema',
  'BicSchema',
  'PaymentInfoSchema',
  // draft and master data (prompt 03b)
  'InvoiceDraftSchema',
  'TenantMasterDataSchema',
  'buildInvoice',
  // extraction (prompt 03b)
  'ExtractedBuyerSchema',
  'ExtractedLineSchema',
  'ExtractedAdjustmentSchema',
  'ExtractionResultSchema',
  // job queue (session 5)
  'JOB_TYPES',
  'JOB_STATUSES',
  'JOB_PAYLOAD_MAX_BYTES',
  'JobPayloadSchema',
  // safe intake (session 5, part 2)
  'INTAKE_ERROR_CODES',
  'INTAKE_LIMITS',
  'INTAKE_MIME',
  'isIntakeErrorCode',
  // text model and extraction provenance (session 6)
  'TEXT_MODEL_LIMITS',
  'EXTRACTION_ERROR_CODES',
  'isExtractionErrorCode',
  'TextModelSchema',
  'TextBlockSchema',
  'TextCellSchema',
  'TextTableSchema',
  'textModelLimitCode',
  'EXTRACTION_TIERS',
  'FIELD_SOURCES',
  'CONFIDENCE_REASONS',
  'PrintedTotalsSchema',
  'FieldProvenanceSchema',
  'ExtractionProvenanceSchema',
  'EMPTY_PRINTED_TOTALS',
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

  it('does not leak internals: helpers and test support are not importable from the entry point', () => {
    const exported = Object.keys(api);
    for (const internal of [
      'parseScaledDecimal',
      'formatScaledDecimal',
      'formatFixedDecimal',
      'TextSchema',
      'baseInput',
      'BASE_PAYMENT',
      'BASE_TOTALS',
      'makeInvoice',
      'clone',
    ]) {
      expect(exported, internal).not.toContain(internal);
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
    const extra = ['BR-IC-11', 'BR-IC-12', 'BR-O-11', 'BR-O-12', 'BR-O-13', 'BR-O-14', 'BR-DE-1'];
    const frozen = [...general, ...category, ...extra];
    expect(frozen).toHaveLength(93);
    const missing = frozen.filter((id) => !(api.RULE_IDS as readonly string[]).includes(id));
    expect(missing).toEqual([]);
  });

  it('works end to end through the public entry point only: draft + master data -> invoice -> totals -> checks', () => {
    const party = (name: string, vatId: string, street: string, postalCode: string) => ({
      name,
      vatId,
      address: { street, postalCode, city: 'Regensburg', country: 'DE' },
    });
    const draft = api.InvoiceDraftSchema.parse({
      documentType: '380',
      issueDate: '2026-12-14',
      buyer: party('Café Beispiel GmbH', 'DE987654328', 'Beispielweg 2', '93049'),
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
    const master = api.TenantMasterDataSchema.parse({
      seller: party('Bäckerei Muster GmbH', 'DE123456788', 'Musterstraße 1', '93047'),
      payment: { meansCode: '58', iban: 'DE89 3704 0044 0532 0130 00' },
    });
    const invoice = api.buildInvoice(draft, master);
    const totals = api.computeTotals(invoice);
    expect(api.formatCents(totals.payable)).toBe('96.30'); // 90.00 + 7 % = 96.30
    expect(invoice.payment?.iban).toBe('DE89370400440532013000'); // canonical form
    expect(api.runChecks(invoice, totals)).toEqual([]);
  });

  it('rejects an injected IBAN in an extraction result and accepts the harmless answer', () => {
    const field = (value: string) => ({ value, confidence: 0.9 });
    const answer = { lines: [{ name: field('Roggenbrot') }] };
    expect(api.ExtractionResultSchema.safeParse(answer).success).toBe(true);
    expect(
      api.ExtractionResultSchema.safeParse({ ...answer, iban: 'DE89370400440532013000' }).success,
    ).toBe(false);
  });
});
