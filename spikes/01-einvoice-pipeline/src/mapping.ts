import type { Invoice } from '@e-invoice-eu/core';
import { type Cents, type InvoiceData, type Totals, lineNet } from './fixture.ts';

/** Integer cents → decimal string without going through floats ("12345" → "123.45"). */
export function money(c: Cents): string {
  const sign = c < 0 ? '-' : '';
  const abs = Math.abs(c);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

// Category S (standard rate) covers both 7 % and 19 % in this fixture.
const vatCategory = (rate: number) => ({
  'cbc:ID': 'S' as const,
  'cbc:Percent': String(rate),
  'cac:TaxScheme': { 'cbc:ID': 'VAT' as const },
});

const address = (a: InvoiceData['buyer']['address']) => ({
  'cbc:StreetName': a.street,
  'cbc:CityName': a.city,
  'cbc:PostalZone': a.postalCode,
  'cac:Country': { 'cbc:IdentificationCode': a.country },
});

const nonEmpty = <T>(xs: T[]) => {
  if (xs.length === 0) throw new Error('invoice needs at least one line');
  return xs as [T, ...T[]];
};

/**
 * The ONE place where our types meet the library's internal (UBL-shaped) format.
 * Totals are passed in, not recomputed here, so the negative test can inject a wrong total.
 * customizationID must come from the target format: the library copies it from the input
 * as-is (observed in 3.4.4), so a wrong value silently changes which rules apply.
 */
export function toLibraryInput(inv: InvoiceData, totals: Totals, customizationID: string): Invoice {
  const cur = inv.currency;
  const a = <K extends string>(key: K, c: Cents) =>
    ({ [key]: money(c), [`${key}@currencyID`]: cur }) as Record<K, string> & Record<`${K}@currencyID`, typeof cur>;

  return {
    'ubl:Invoice': {
      'cbc:CustomizationID': customizationID,
      'cbc:ProfileID': 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
      'cbc:ID': inv.number,
      'cbc:IssueDate': inv.issueDate,
      'cbc:DueDate': inv.dueDate,
      'cbc:InvoiceTypeCode': '380',
      'cbc:DocumentCurrencyCode': cur,
      'cbc:BuyerReference': inv.buyerReference,
      'cac:AccountingSupplierParty': {
        'cac:Party': {
          'cbc:EndpointID': inv.seller.email,
          'cbc:EndpointID@schemeID': 'EM',
          'cac:PartyName': { 'cbc:Name': inv.seller.name },
          'cac:PostalAddress': address(inv.seller.address),
          'cac:PartyTaxScheme': [{ 'cbc:CompanyID': inv.seller.vatId, 'cac:TaxScheme': { 'cbc:ID': 'VAT' } }],
          'cac:PartyLegalEntity': { 'cbc:RegistrationName': inv.seller.name },
          'cac:Contact': {
            'cbc:Name': inv.seller.contact.name,
            'cbc:Telephone': inv.seller.contact.phone,
            'cbc:ElectronicMail': inv.seller.contact.email,
          },
        },
      },
      'cac:AccountingCustomerParty': {
        'cac:Party': {
          'cbc:EndpointID': inv.buyer.email,
          'cbc:EndpointID@schemeID': 'EM',
          'cac:PartyName': { 'cbc:Name': inv.buyer.name },
          'cac:PostalAddress': address(inv.buyer.address),
          'cac:PartyTaxScheme': { 'cbc:CompanyID': inv.buyer.vatId, 'cac:TaxScheme': { 'cbc:ID': 'VAT' } },
          'cac:PartyLegalEntity': { 'cbc:RegistrationName': inv.buyer.name },
        },
      },
      'cac:Delivery': { 'cbc:ActualDeliveryDate': inv.deliveryDate },
      'cac:PaymentMeans': [
        {
          'cbc:PaymentMeansCode': '58', // SEPA credit transfer
          'cbc:PaymentID': inv.number,
          'cac:PayeeFinancialAccount': {
            'cbc:ID': inv.seller.iban,
            'cbc:Name': inv.seller.name,
            'cac:FinancialInstitutionBranch': { 'cbc:ID': inv.seller.bic },
          },
        },
      ],
      'cac:PaymentTerms': { 'cbc:Note': inv.paymentTerms },
      'cac:AllowanceCharge': [
        {
          'cbc:ChargeIndicator': 'false',
          'cbc:AllowanceChargeReasonCode': inv.allowance.reasonCode,
          'cbc:AllowanceChargeReason': inv.allowance.reason,
          ...a('cbc:Amount', inv.allowance.amount),
          'cac:TaxCategory': vatCategory(inv.allowance.vatRate),
        },
      ],
      'cac:TaxTotal': [
        {
          ...a('cbc:TaxAmount', totals.taxTotal),
          'cac:TaxSubtotal': totals.vat.map((v) => ({
            ...a('cbc:TaxableAmount', v.taxable),
            ...a('cbc:TaxAmount', v.tax),
            'cac:TaxCategory': vatCategory(v.rate),
          })),
        },
      ],
      'cac:LegalMonetaryTotal': {
        ...a('cbc:LineExtensionAmount', totals.lineTotal),
        ...a('cbc:TaxExclusiveAmount', totals.taxExclusive),
        ...a('cbc:TaxInclusiveAmount', totals.taxInclusive),
        ...a('cbc:AllowanceTotalAmount', totals.allowanceTotal),
        ...a('cbc:PayableAmount', totals.payable),
      },
      'cac:InvoiceLine': nonEmpty(inv.lines.map(invoiceLine)),
    },
  };

  function invoiceLine(l: InvoiceData['lines'][number]) {
    return {
      'cbc:ID': l.id,
      'cbc:InvoicedQuantity': String(l.quantity),
      'cbc:InvoicedQuantity@unitCode': l.unitCode,
      ...a('cbc:LineExtensionAmount', lineNet(l)),
      'cac:Item': { 'cbc:Name': l.name, 'cac:ClassifiedTaxCategory': vatCategory(l.vatRate) },
      'cac:Price': a('cbc:PriceAmount', l.unitPrice),
    };
  }
}
