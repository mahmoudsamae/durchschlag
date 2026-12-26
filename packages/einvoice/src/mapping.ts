import {
  type Cents,
  type DocumentAdjustment,
  formatCents,
  formatPrice,
  formatQuantity,
  formatVatRate,
  type Invoice,
  type LineAdjustment,
  lineNetAmount,
  type Party,
  parsePrice,
  parseQuantity,
  parseVatRate,
  type Totals,
} from '@durchschlag/core';
import type { Invoice as LibraryInvoice } from '@e-invoice-eu/core';

import { type EInvoiceFormat, FORMAT_SPECS } from './formats.js';
import { paymentTermsNote } from './payment-terms.js';

// The ONE place where our invoice meets the input format of @e-invoice-eu/core (UBL-shaped JSON; the library
// converts it to CII). No arithmetic happens here: every amount comes from `Totals` (computeTotals in
// packages/core) or from the invoice itself, and `amount()` is the only conversion from cents to an XML decimal.

/** Seller contact (BG-6). Required by XRechnung (BR-DE-2, BR-DE-5, BR-DE-6, BR-DE-7); comes from tenant master data. */
export interface SellerContact {
  readonly name: string;
  readonly phone: string;
  readonly email: string;
}

export interface MappingOptions {
  readonly sellerContact?: SellerContact | undefined;
}

/** Integer cents to the XML decimal "1234.56". The only money conversion of the XML output (AGENTS.md rule 6). */
const amount = (value: Cents): string => formatCents(value);

// Values below were validated by InvoiceSchema; a failed parse here means the caller skipped it.
function must<T>(r: { ok: true; value: T } | { ok: false }, what: string): T {
  if (!r.ok) throw new RangeError(`invalid ${what}: parse the invoice with InvoiceSchema first`);
  return r.value;
}
const quantity = (s: string): string => formatQuantity(must(parseQuantity(s), 'quantity'));
const price = (s: string): string => formatPrice(must(parsePrice(s), 'unit price'));
const rate = (s: string): string => formatVatRate(must(parseVatRate(s), 'VAT rate'));

type Category = 'S' | 'Z' | 'E' | 'AE' | 'K' | 'G' | 'O';

// Code lists (ISO 3166-1, VATEX, UN/ECE Rec. 20) are literal unions in the library's types. Core checks the form
// only; the library's JSON schema checks the list at runtime and KoSIT checks it again. These casts are the
// boundary, nothing more.
type Doc = LibraryInvoice['ubl:Invoice'];
type SellerParty = Doc['cac:AccountingSupplierParty']['cac:Party'];
type CountryCode = SellerParty['cac:PostalAddress']['cac:Country']['cbc:IdentificationCode'];
type TaxSchemes = NonNullable<SellerParty['cac:PartyTaxScheme']>;
type TaxSchemeEntry = TaxSchemes[number];
type Line = Doc['cac:InvoiceLine'][number];
type UnitCode = NonNullable<Line['cbc:InvoicedQuantity@unitCode']>;
type Subtotal = NonNullable<Doc['cac:TaxTotal'][0]['cac:TaxSubtotal']>[number];
type LineAllowanceCharge = NonNullable<Line['cac:AllowanceCharge']>[number];
type DocumentAllowanceCharge = NonNullable<Doc['cac:AllowanceCharge']>[number];
type ExemptionCode = NonNullable<Subtotal['cac:TaxCategory']['cbc:TaxExemptionReasonCode']>;

function requireNumber(invoice: Invoice): string {
  // BT-1 is assigned at finalization (ADR-0005); the pipeline refuses a draft before it gets here.
  if (invoice.number === undefined)
    throw new RangeError('an e-invoice needs an invoice number (BT-1)');
  return invoice.number;
}

function nonEmpty<T>(items: T[]): [T, ...T[]] {
  // InvoiceSchema requires at least one line (BR-16).
  if (items.length === 0) throw new RangeError('an invoice needs at least one line');
  return items as [T, ...T[]];
}

function taxCategory(vat: { category: Category; rate?: string | undefined }) {
  return {
    'cbc:ID': vat.category,
    // Category O carries no rate (BR-O-05..07); every other category does, 0 included.
    ...(vat.category === 'O' || vat.rate === undefined ? {} : { 'cbc:Percent': rate(vat.rate) }),
    'cac:TaxScheme': { 'cbc:ID': 'VAT' as const },
  };
}

const address = (a: Party['address']) => ({
  'cbc:StreetName': a.street,
  'cbc:CityName': a.city,
  'cbc:PostalZone': a.postalCode,
  'cac:Country': { 'cbc:IdentificationCode': a.country as CountryCode },
});

/** Seller VAT id (BT-31, scheme VAT) and Steuernummer (BT-32, scheme FC), in that order. */
function sellerTaxSchemes(seller: Party): { 'cac:PartyTaxScheme'?: TaxSchemes } {
  const schemes: TaxSchemeEntry[] = [
    ...(seller.vatId === undefined
      ? []
      : [{ 'cbc:CompanyID': seller.vatId, 'cac:TaxScheme': { 'cbc:ID': 'VAT' } }]),
    ...(seller.taxRegistrationId === undefined
      ? []
      : [{ 'cbc:CompanyID': seller.taxRegistrationId, 'cac:TaxScheme': { 'cbc:ID': 'FC' } }]),
  ];
  // At most two entries by construction (one per optional field), which is what the library's tuple type expresses.
  return schemes.length === 0 ? {} : { 'cac:PartyTaxScheme': schemes as TaxSchemes };
}

/**
 * Builds the library input. `totals` is a parameter (not computed here) so that this function cannot do math and so
 * that the rule cross-check can feed deliberately wrong totals; production code passes `computeTotals(invoice)`.
 */
export function toLibraryInput(
  invoice: Invoice,
  totals: Totals,
  format: EInvoiceFormat,
  options: MappingOptions = {},
): LibraryInvoice {
  const cur = invoice.currency;
  const money = <K extends string>(key: K, value: Cents) =>
    ({ [key]: amount(value), [`${key}@currencyID`]: cur }) as Record<K, string> &
      Record<`${K}@currencyID`, 'EUR'>;
  const { seller, buyer } = invoice;
  const contact = options.sellerContact;
  const payment = invoice.payment;
  const terms = paymentTermsNote(invoice, totals.payable);

  const lines = invoice.lines.map((line) => ({
    'cbc:ID': line.id,
    'cbc:InvoicedQuantity': quantity(line.quantity),
    'cbc:InvoicedQuantity@unitCode': line.unitCode as UnitCode,
    ...money('cbc:LineExtensionAmount', lineNetAmount(line)),
    ...(line.allowances.length + line.charges.length === 0
      ? {}
      : {
          'cac:AllowanceCharge': [
            ...line.allowances.map((a) => lineAdjustment(false, a)),
            ...line.charges.map((c) => lineAdjustment(true, c)),
          ],
        }),
    'cac:Item': { 'cbc:Name': line.name, 'cac:ClassifiedTaxCategory': taxCategory(line.vat) },
    // BT-146 is a price with up to 4 decimals, not an amount in cents.
    'cac:Price': { 'cbc:PriceAmount': price(line.unitPrice), 'cbc:PriceAmount@currencyID': cur },
  }));

  // Reason codes are UNTDID 5189 (allowances) or 7161 (charges); the library types them as one code-list union.
  function lineAdjustment(charge: boolean, a: LineAdjustment): LineAllowanceCharge {
    return {
      'cbc:ChargeIndicator': charge ? 'true' : 'false',
      ...(a.reasonCode === undefined ? {} : { 'cbc:AllowanceChargeReasonCode': a.reasonCode }),
      ...(a.reason === undefined ? {} : { 'cbc:AllowanceChargeReason': a.reason }),
      ...money('cbc:Amount', a.amount),
    } as LineAllowanceCharge;
  }

  function documentAdjustment(charge: boolean, a: DocumentAdjustment): DocumentAllowanceCharge {
    return {
      'cbc:ChargeIndicator': charge ? 'true' : 'false',
      ...(a.reasonCode === undefined ? {} : { 'cbc:AllowanceChargeReasonCode': a.reasonCode }),
      ...(a.reason === undefined ? {} : { 'cbc:AllowanceChargeReason': a.reason }),
      ...money('cbc:Amount', a.amount),
      'cac:TaxCategory': taxCategory(a.vat),
    } as DocumentAllowanceCharge;
  }

  const documentAdjustments = [
    ...invoice.allowances.map((a) => documentAdjustment(false, a)),
    ...invoice.charges.map((c) => documentAdjustment(true, c)),
  ];

  const result: LibraryInvoice = {
    'ubl:Invoice': {
      'cbc:CustomizationID': FORMAT_SPECS[format].customizationId,
      'cbc:ID': requireNumber(invoice),
      'cbc:IssueDate': invoice.issueDate,
      ...(invoice.dueDate === undefined ? {} : { 'cbc:DueDate': invoice.dueDate }),
      'cbc:InvoiceTypeCode': invoice.documentType,
      ...(invoice.note === undefined ? {} : { 'cbc:Note': invoice.note }),
      'cbc:DocumentCurrencyCode': cur,
      ...(invoice.buyerReference === undefined
        ? {}
        : { 'cbc:BuyerReference': invoice.buyerReference }),
      ...(invoice.precedingInvoice === undefined
        ? {}
        : {
            'cac:BillingReference': [
              {
                'cac:InvoiceDocumentReference': {
                  'cbc:ID': invoice.precedingInvoice.number,
                  ...(invoice.precedingInvoice.issueDate === undefined
                    ? {}
                    : { 'cbc:IssueDate': invoice.precedingInvoice.issueDate }),
                },
              },
            ],
          }),
      ...(invoice.period === undefined
        ? {}
        : {
            'cac:InvoicePeriod': {
              ...(invoice.period.start === undefined
                ? {}
                : { 'cbc:StartDate': invoice.period.start }),
              ...(invoice.period.end === undefined ? {} : { 'cbc:EndDate': invoice.period.end }),
            },
          }),
      'cac:AccountingSupplierParty': {
        'cac:Party': {
          ...(seller.email === undefined
            ? {}
            : { 'cbc:EndpointID': seller.email, 'cbc:EndpointID@schemeID': 'EM' }),
          ...(seller.identifier === undefined
            ? {}
            : { 'cac:PartyIdentification': [{ 'cbc:ID': seller.identifier }] }),
          'cac:PartyName': { 'cbc:Name': seller.name },
          'cac:PostalAddress': address(seller.address),
          ...sellerTaxSchemes(seller),
          'cac:PartyLegalEntity': {
            'cbc:RegistrationName': seller.name,
            ...(seller.legalRegistrationId === undefined
              ? {}
              : { 'cbc:CompanyID': seller.legalRegistrationId }),
          },
          ...(contact === undefined
            ? {}
            : {
                'cac:Contact': {
                  'cbc:Name': contact.name,
                  'cbc:Telephone': contact.phone,
                  'cbc:ElectronicMail': contact.email,
                },
              }),
        },
      },
      'cac:AccountingCustomerParty': {
        'cac:Party': {
          ...(buyer.email === undefined
            ? {}
            : { 'cbc:EndpointID': buyer.email, 'cbc:EndpointID@schemeID': 'EM' }),
          ...(buyer.identifier === undefined
            ? {}
            : { 'cac:PartyIdentification': { 'cbc:ID': buyer.identifier } }),
          'cac:PartyName': { 'cbc:Name': buyer.name },
          'cac:PostalAddress': address(buyer.address),
          ...(buyer.vatId === undefined
            ? {}
            : {
                'cac:PartyTaxScheme': {
                  'cbc:CompanyID': buyer.vatId,
                  'cac:TaxScheme': { 'cbc:ID': 'VAT' },
                },
              }),
          'cac:PartyLegalEntity': {
            'cbc:RegistrationName': buyer.name,
            ...(buyer.legalRegistrationId === undefined
              ? {}
              : { 'cbc:CompanyID': buyer.legalRegistrationId }),
          },
        },
      },
      ...(invoice.delivery === undefined
        ? {}
        : {
            'cac:Delivery': {
              ...(invoice.delivery.date === undefined
                ? {}
                : { 'cbc:ActualDeliveryDate': invoice.delivery.date }),
              ...(invoice.delivery.country === undefined
                ? {}
                : {
                    'cac:DeliveryLocation': {
                      'cac:Address': {
                        'cac:Country': {
                          'cbc:IdentificationCode': invoice.delivery.country as CountryCode,
                        },
                      },
                    },
                  }),
            },
          }),
      ...(payment === undefined
        ? {}
        : {
            'cac:PaymentMeans': [
              {
                'cbc:PaymentMeansCode': payment.meansCode,
                ...(payment.remittanceInfo === undefined
                  ? {}
                  : { 'cbc:PaymentID': payment.remittanceInfo }),
                'cac:PayeeFinancialAccount': {
                  'cbc:ID': payment.iban,
                  ...(payment.bic === undefined
                    ? {}
                    : { 'cac:FinancialInstitutionBranch': { 'cbc:ID': payment.bic } }),
                },
              },
            ],
          }),
      ...(terms === undefined ? {} : { 'cac:PaymentTerms': { 'cbc:Note': terms } }),
      ...(documentAdjustments.length === 0 ? {} : { 'cac:AllowanceCharge': documentAdjustments }),
      'cac:TaxTotal': [
        {
          ...money('cbc:TaxAmount', totals.taxTotal),
          'cac:TaxSubtotal': totals.vat.map((v) => ({
            ...money('cbc:TaxableAmount', v.taxable),
            ...money('cbc:TaxAmount', v.tax),
            'cac:TaxCategory': {
              ...taxCategory(v),
              ...(v.exemptionReasonCode === undefined
                ? {}
                : { 'cbc:TaxExemptionReasonCode': v.exemptionReasonCode as ExemptionCode }),
              ...(v.exemptionReason === undefined
                ? {}
                : { 'cbc:TaxExemptionReason': v.exemptionReason }),
            },
          })),
        },
      ],
      'cac:LegalMonetaryTotal': {
        ...money('cbc:LineExtensionAmount', totals.lineTotal),
        ...money('cbc:TaxExclusiveAmount', totals.taxExclusive),
        ...money('cbc:TaxInclusiveAmount', totals.taxInclusive),
        ...(invoice.allowances.length === 0
          ? {}
          : money('cbc:AllowanceTotalAmount', totals.allowanceTotal)),
        ...(invoice.charges.length === 0 ? {} : money('cbc:ChargeTotalAmount', totals.chargeTotal)),
        ...(invoice.prepaid === undefined ? {} : money('cbc:PrepaidAmount', totals.prepaid)),
        ...(invoice.roundingAmount === undefined
          ? {}
          : money('cbc:PayableRoundingAmount', totals.roundingAmount)),
        ...money('cbc:PayableAmount', totals.payable),
      },
      'cac:InvoiceLine': nonEmpty(lines),
    },
  };
  return result;
}
