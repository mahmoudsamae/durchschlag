import {
  INCOMING_MAX_LINES,
  type IncomingAccount,
  type IncomingAdjustment,
  type IncomingInvoice,
  IncomingInvoiceSchema,
  type IncomingLine,
  type IncomingParty,
  type IncomingProblem,
  type IncomingVatGroup,
  isValidIsoDate,
  parseSkontoTerms,
} from '@durchschlag/core';

import type { XmlElement } from '../safe-xml.js';
import type { IncomingRoot } from './decode.js';

// Reads a received CII or UBL document into the tolerant IncomingInvoice model (ADR-0021). Nothing is computed,
// converted or filled in: a value that is absent is null, a value that cannot be read is null and listed in
// `problems`. For every value the number of its XML element (document order) is kept, so that the X-ray view can
// point from the readable invoice to the exact place in the XML, for both syntaxes, without a mapping table.

/** Element numbers in document order, as `elementsInOrder` of the same document yields them. */
export function elementsInOrder(root: XmlElement): XmlElement[] {
  const out: XmlElement[] = [];
  const stack = [root];
  for (let element = stack.pop(); element !== undefined; element = stack.pop()) {
    out.push(element);
    for (let i = element.children.length - 1; i >= 0; i -= 1) {
      const child = element.children[i];
      if (child) stack.push(child);
    }
  }
  return out;
}

const all = (from: XmlElement | undefined, name: string): XmlElement[] =>
  from?.children.filter((c) => c.name === name) ?? [];

/** The first element at a path of local names, separated by "/". */
const find = (from: XmlElement | undefined, path: string): XmlElement | undefined =>
  path.split('/').reduce<XmlElement | undefined>((e, name) => all(e, name)[0], from);

const PARTY_TEXT = 500;
const LONG_TEXT = 2000;

class Reader {
  readonly problems: IncomingProblem[] = [];
  readonly sources: Record<string, number> = {};
  private readonly numbers: Map<XmlElement, number>;

  constructor(root: XmlElement) {
    this.numbers = new Map(elementsInOrder(root).map((e, i) => [e, i]));
  }

  private problem(field: string, code: IncomingProblem['code']): void {
    if (this.problems.length < 100) this.problems.push({ field: field.slice(0, 80), code });
  }

  private note(field: string, element: XmlElement): void {
    const n = this.numbers.get(element);
    if (n !== undefined && field !== '') this.sources[field.slice(0, 80)] = n;
  }

  /** Trimmed text of an element; null when absent or empty. */
  textOf(element: XmlElement | undefined, field: string, max = LONG_TEXT): string | null {
    if (!element) return null;
    const value = element.text.trim();
    if (value === '') return null;
    this.note(field, element);
    if (value.length <= max) return value;
    this.problem(field, 'truncated');
    return value.slice(0, max);
  }

  text(from: XmlElement | undefined, path: string, field: string, max?: number): string | null {
    return this.textOf(find(from, path), field, max);
  }

  decimalOf(element: XmlElement | undefined, field: string): string | null {
    const raw = this.textOf(element, field, 80);
    if (raw === null) return null;
    // xsd:decimal allows "+5", ".5" and "5."; the model holds "5" and "0.5".
    const match = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(raw);
    const integer = match?.[2]?.replace(/^0+(?=\d)/, '') ?? '';
    const fraction = match?.[3] ?? '';
    const kept = fraction.length > 10 ? fraction.replace(/0+$/, '') : fraction;
    if (!match || (integer === '' && fraction === '') || integer.length > 15 || kept.length > 10) {
      this.problem(field, 'unreadable');
      return null;
    }
    return `${match[1] === '-' ? '-' : ''}${integer || '0'}${kept === '' ? '' : `.${kept}`}`;
  }

  decimal(from: XmlElement | undefined, path: string, field: string): string | null {
    return this.decimalOf(find(from, path), field);
  }

  private date(element: XmlElement | undefined, field: string, pattern: RegExp): string | null {
    const raw = this.textOf(element, field, 40);
    if (raw === null) return null;
    const match = pattern.exec(raw);
    const iso = match ? `${match[1] ?? ''}-${match[2] ?? ''}-${match[3] ?? ''}` : '';
    if (isValidIsoDate(iso)) return iso;
    this.problem(field, 'unreadable');
    return null;
  }

  /** CII: DateTimeString, format 102 (YYYYMMDD). */
  ciiDate(from: XmlElement | undefined, path: string, field: string): string | null {
    return this.date(find(from, `${path}/DateTimeString`), field, /^(\d{4})(\d{2})(\d{2})$/);
  }

  /** UBL: xsd:date, which may carry a time zone. */
  ublDate(from: XmlElement | undefined, path: string, field: string): string | null {
    return this.date(find(from, path), field, /^(\d{4})-(\d{2})-(\d{2})(?:Z|[+-]\d{2}:\d{2})?$/);
  }

  limit<T>(list: readonly T[], max: number, field: string): T[] {
    if (list.length > max) this.problem(field, 'truncated');
    return list.slice(0, max);
  }

  finish(invoice: Omit<IncomingInvoice, 'problems' | 'sources' | 'skonto'>): IncomingInvoice {
    return IncomingInvoiceSchema.parse({
      ...invoice,
      skonto: parseSkontoTerms(invoice.paymentTerms),
      problems: this.problems,
      sources: this.sources,
    });
  }
}

const account = (
  r: Reader,
  i: number,
  iban: XmlElement | undefined,
  bic: XmlElement | undefined,
  holder: XmlElement | undefined,
): IncomingAccount | null => {
  const value = r.textOf(iban, `accounts[${String(i)}].iban`, 64);
  if (value === null) return null;
  return {
    iban: value,
    bic: r.textOf(bic, `accounts[${String(i)}].bic`, 40),
    holder: r.textOf(holder, `accounts[${String(i)}].holder`, PARTY_TEXT),
  };
};

/** Joins the payment terms of a document: several elements are several lines. */
const joined = (values: readonly (string | null)[]): string | null => {
  const text = values.filter((v) => v !== null).join('\n');
  return text === '' ? null : text.slice(0, LONG_TEXT);
};

// --- CII ------------------------------------------------------------------------------------------------------

function ciiParty(r: Reader, party: XmlElement | undefined, at: string): IncomingParty {
  const address = find(party, 'PostalTradeAddress');
  const contact = find(party, 'DefinedTradeContact');
  const registration = (scheme: string) =>
    all(party, 'SpecifiedTaxRegistration')
      .map((t) => find(t, 'ID'))
      .find((id) => id?.attributes['schemeID'] === scheme);
  const t = (from: XmlElement | undefined, path: string, field: string) =>
    r.text(from, path, `${at}.${field}`, PARTY_TEXT);
  return {
    name: t(party, 'Name', 'name'),
    vatId: r.textOf(registration('VA'), `${at}.vatId`, 40),
    taxNumber: r.textOf(registration('FC'), `${at}.taxNumber`, 40),
    street: t(address, 'LineOne', 'street'),
    postalCode: t(address, 'PostcodeCode', 'postalCode'),
    city: t(address, 'CityName', 'city'),
    country: t(address, 'CountryID', 'country'),
    email:
      t(contact, 'EmailURIUniversalCommunication/URIID', 'email') ??
      t(party, 'URIUniversalCommunication/URIID', 'email'),
    phone: t(contact, 'TelephoneUniversalCommunication/CompleteNumber', 'phone'),
    contact: t(contact, 'PersonName', 'contact') ?? t(contact, 'DepartmentName', 'contact'),
  };
}

function ciiAdjustment(r: Reader, a: XmlElement, at: string): IncomingAdjustment {
  const indicator = find(a, 'ChargeIndicator/Indicator')?.text.trim();
  return {
    charge: indicator === 'true' || indicator === '1',
    amount: r.decimal(a, 'ActualAmount', `${at}.amount`),
    reason: r.text(a, 'Reason', `${at}.reason`, PARTY_TEXT),
    category: r.text(a, 'CategoryTradeTax/CategoryCode', `${at}.category`, 10),
    rate: r.decimal(a, 'CategoryTradeTax/RateApplicablePercent', `${at}.rate`),
  };
}

function ciiLine(r: Reader, line: XmlElement, i: number): IncomingLine {
  const at = `lines[${String(i)}]`;
  const product = find(line, 'SpecifiedTradeProduct');
  const price = find(line, 'SpecifiedLineTradeAgreement/NetPriceProductTradePrice');
  const quantity = find(line, 'SpecifiedLineTradeDelivery/BilledQuantity');
  const settlement = find(line, 'SpecifiedLineTradeSettlement');
  return {
    id: r.text(line, 'AssociatedDocumentLineDocument/LineID', `${at}.id`, 100),
    name: r.text(product, 'Name', `${at}.name`, PARTY_TEXT),
    description: r.text(product, 'Description', `${at}.description`),
    quantity: r.decimalOf(quantity, `${at}.quantity`),
    unitCode: quantity?.attributes['unitCode']?.slice(0, 10) ?? null,
    unitPrice: r.decimal(price, 'ChargeAmount', `${at}.unitPrice`),
    baseQuantity: r.decimal(price, 'BasisQuantity', `${at}.baseQuantity`),
    adjustments: r
      .limit(all(settlement, 'SpecifiedTradeAllowanceCharge'), 50, `${at}.adjustments`)
      .map((a, k) => ciiAdjustment(r, a, `${at}.adjustments[${String(k)}]`)),
    netAmount: r.decimal(
      settlement,
      'SpecifiedTradeSettlementLineMonetarySummation/LineTotalAmount',
      `${at}.netAmount`,
    ),
    category: r.text(settlement, 'ApplicableTradeTax/CategoryCode', `${at}.category`, 10),
    rate: r.decimal(settlement, 'ApplicableTradeTax/RateApplicablePercent', `${at}.rate`),
  };
}

function readCii(root: XmlElement): IncomingInvoice {
  const r = new Reader(root);
  const document = find(root, 'ExchangedDocument');
  const transaction = find(root, 'SupplyChainTradeTransaction');
  const agreement = find(transaction, 'ApplicableHeaderTradeAgreement');
  const settlement = find(transaction, 'ApplicableHeaderTradeSettlement');
  const summation = find(settlement, 'SpecifiedTradeSettlementHeaderMonetarySummation');
  const terms = all(settlement, 'SpecifiedTradePaymentTerms');
  const means = r.limit(all(settlement, 'SpecifiedTradeSettlementPaymentMeans'), 10, 'accounts');
  const currency = r.text(settlement, 'InvoiceCurrencyCode', 'currency', 10);
  const typeCode = r.text(document, 'TypeCode', 'typeCode', 10);
  // BT-110 is in the invoice currency; a second TaxTotalAmount may state it in the accounting currency.
  const taxTotals = all(summation, 'TaxTotalAmount');
  const total = (name: string, field: string) => r.decimal(summation, name, `totals.${field}`);

  const due = terms.find((t) => find(t, 'DueDateDateTime'));
  return r.finish({
    syntax: 'cii',
    profile: r.text(
      root,
      'ExchangedDocumentContext/GuidelineSpecifiedDocumentContextParameter/ID',
      'profile',
    ),
    number: r.text(document, 'ID', 'number', 200),
    typeCode,
    creditNote: typeCode === '381',
    issueDate: r.ciiDate(document, 'IssueDateTime', 'issueDate'),
    dueDate: r.ciiDate(due, 'DueDateDateTime', 'dueDate'),
    deliveryDate: r.ciiDate(
      transaction,
      'ApplicableHeaderTradeDelivery/ActualDeliverySupplyChainEvent/OccurrenceDateTime',
      'deliveryDate',
    ),
    currency,
    buyerReference: r.text(agreement, 'BuyerReference', 'buyerReference', PARTY_TEXT),
    orderReference: r.text(
      agreement,
      'BuyerOrderReferencedDocument/IssuerAssignedID',
      'orderReference',
      PARTY_TEXT,
    ),
    seller: ciiParty(r, find(agreement, 'SellerTradeParty'), 'seller'),
    buyer: ciiParty(r, find(agreement, 'BuyerTradeParty'), 'buyer'),
    payeeName: r.text(settlement, 'PayeeTradeParty/Name', 'payeeName', PARTY_TEXT),
    lines: r
      .limit(all(transaction, 'IncludedSupplyChainTradeLineItem'), INCOMING_MAX_LINES, 'lines')
      .map((line, i) => ciiLine(r, line, i)),
    adjustments: r
      .limit(all(settlement, 'SpecifiedTradeAllowanceCharge'), 100, 'adjustments')
      .map((a, i) => ciiAdjustment(r, a, `adjustments[${String(i)}]`)),
    vatGroups: r
      .limit(all(settlement, 'ApplicableTradeTax'), 100, 'vatGroups')
      .map((tax, i): IncomingVatGroup => {
        const at = `vatGroups[${String(i)}]`;
        return {
          category: r.text(tax, 'CategoryCode', `${at}.category`, 10),
          rate: r.decimal(tax, 'RateApplicablePercent', `${at}.rate`),
          taxable: r.decimal(tax, 'BasisAmount', `${at}.taxable`),
          tax: r.decimal(tax, 'CalculatedAmount', `${at}.tax`),
          exemptionReason: r.text(tax, 'ExemptionReason', `${at}.exemptionReason`),
        };
      }),
    totals: {
      lineTotal: total('LineTotalAmount', 'lineTotal'),
      allowanceTotal: total('AllowanceTotalAmount', 'allowanceTotal'),
      chargeTotal: total('ChargeTotalAmount', 'chargeTotal'),
      taxExclusive: total('TaxBasisTotalAmount', 'taxExclusive'),
      taxTotal: r.decimalOf(
        taxTotals.find((t) => t.attributes['currencyID'] === currency) ?? taxTotals[0],
        'totals.taxTotal',
      ),
      taxInclusive: total('GrandTotalAmount', 'taxInclusive'),
      prepaid: total('TotalPrepaidAmount', 'prepaid'),
      rounding: total('RoundingAmount', 'rounding'),
      payable: total('DuePayableAmount', 'payable'),
    },
    accounts: means.flatMap((m, i) => {
      const found = account(
        r,
        i,
        find(m, 'PayeePartyCreditorFinancialAccount/IBANID') ??
          find(m, 'PayeePartyCreditorFinancialAccount/ProprietaryID'),
        find(m, 'PayeeSpecifiedCreditorFinancialInstitution/BICID'),
        find(m, 'PayeePartyCreditorFinancialAccount/AccountName'),
      );
      return found ? [found] : [];
    }),
    paymentMeansCode: r.textOf(find(means[0], 'TypeCode'), 'paymentMeansCode', 10),
    paymentReference: r.text(settlement, 'PaymentReference', 'paymentReference', PARTY_TEXT),
    paymentTerms: joined(
      terms.map((t, i) => r.text(t, 'Description', i === 0 ? 'paymentTerms' : '')),
    ),
    notes: r
      .limit(all(document, 'IncludedNote'), 50, 'notes')
      .flatMap((n, i) => r.text(n, 'Content', `notes[${String(i)}]`) ?? []),
  });
}

// --- UBL ------------------------------------------------------------------------------------------------------

function ublParty(r: Reader, wrapper: XmlElement | undefined, at: string): IncomingParty {
  const party = find(wrapper, 'Party');
  const address = find(party, 'PostalAddress');
  const contact = find(party, 'Contact');
  const schemes = all(party, 'PartyTaxScheme');
  const scheme = (vat: boolean) =>
    find(
      schemes.find((s) => (find(s, 'TaxScheme/ID')?.text.trim() === 'VAT') === vat),
      'CompanyID',
    );
  const t = (from: XmlElement | undefined, path: string, field: string) =>
    r.text(from, path, `${at}.${field}`, PARTY_TEXT);
  return {
    // BT-27 and BT-44 are the registration name; PartyName is the trading name.
    name:
      t(party, 'PartyLegalEntity/RegistrationName', 'name') ?? t(party, 'PartyName/Name', 'name'),
    vatId: r.textOf(scheme(true), `${at}.vatId`, 40),
    taxNumber: r.textOf(scheme(false), `${at}.taxNumber`, 40),
    street: t(address, 'StreetName', 'street'),
    postalCode: t(address, 'PostalZone', 'postalCode'),
    city: t(address, 'CityName', 'city'),
    country: t(address, 'Country/IdentificationCode', 'country'),
    email: t(contact, 'ElectronicMail', 'email') ?? t(party, 'EndpointID', 'email'),
    phone: t(contact, 'Telephone', 'phone'),
    contact: t(contact, 'Name', 'contact'),
  };
}

function ublAdjustment(r: Reader, a: XmlElement, at: string): IncomingAdjustment {
  return {
    charge: find(a, 'ChargeIndicator')?.text.trim() === 'true',
    amount: r.decimal(a, 'Amount', `${at}.amount`),
    reason: r.text(a, 'AllowanceChargeReason', `${at}.reason`, PARTY_TEXT),
    category: r.text(a, 'TaxCategory/ID', `${at}.category`, 10),
    rate: r.decimal(a, 'TaxCategory/Percent', `${at}.rate`),
  };
}

function ublLine(r: Reader, line: XmlElement, i: number): IncomingLine {
  const at = `lines[${String(i)}]`;
  const item = find(line, 'Item');
  const price = find(line, 'Price');
  const quantity = find(line, 'InvoicedQuantity') ?? find(line, 'CreditedQuantity');
  return {
    id: r.text(line, 'ID', `${at}.id`, 100),
    name: r.text(item, 'Name', `${at}.name`, PARTY_TEXT),
    description: r.text(item, 'Description', `${at}.description`),
    quantity: r.decimalOf(quantity, `${at}.quantity`),
    unitCode: quantity?.attributes['unitCode']?.slice(0, 10) ?? null,
    unitPrice: r.decimal(price, 'PriceAmount', `${at}.unitPrice`),
    baseQuantity: r.decimal(price, 'BaseQuantity', `${at}.baseQuantity`),
    adjustments: r
      .limit(all(line, 'AllowanceCharge'), 50, `${at}.adjustments`)
      .map((a, k) => ublAdjustment(r, a, `${at}.adjustments[${String(k)}]`)),
    netAmount: r.decimal(line, 'LineExtensionAmount', `${at}.netAmount`),
    category: r.text(item, 'ClassifiedTaxCategory/ID', `${at}.category`, 10),
    rate: r.decimal(item, 'ClassifiedTaxCategory/Percent', `${at}.rate`),
  };
}

function readUbl(root: XmlElement, creditNote: boolean): IncomingInvoice {
  const r = new Reader(root);
  const currency = r.text(root, 'DocumentCurrencyCode', 'currency', 10);
  const means = r.limit(all(root, 'PaymentMeans'), 10, 'accounts');
  const totals = find(root, 'LegalMonetaryTotal');
  const taxTotals = all(root, 'TaxTotal');
  const taxTotal =
    taxTotals.find((t) => find(t, 'TaxAmount')?.attributes['currencyID'] === currency) ??
    taxTotals[0];
  const total = (name: string, field: string) => r.decimal(totals, name, `totals.${field}`);
  const lines = all(root, creditNote ? 'CreditNoteLine' : 'InvoiceLine');
  const payee = find(root, 'PayeeParty');

  return r.finish({
    syntax: 'ubl',
    profile: r.text(root, 'CustomizationID', 'profile'),
    number: r.text(root, 'ID', 'number', 200),
    typeCode: r.text(root, creditNote ? 'CreditNoteTypeCode' : 'InvoiceTypeCode', 'typeCode', 10),
    creditNote,
    issueDate: r.ublDate(root, 'IssueDate', 'issueDate'),
    // A UBL credit note has no DueDate of its own: it sits in the payment means.
    dueDate: find(root, 'DueDate')
      ? r.ublDate(root, 'DueDate', 'dueDate')
      : r.ublDate(means[0], 'PaymentDueDate', 'dueDate'),
    deliveryDate: r.ublDate(root, 'Delivery/ActualDeliveryDate', 'deliveryDate'),
    currency,
    buyerReference: r.text(root, 'BuyerReference', 'buyerReference', PARTY_TEXT),
    orderReference: r.text(root, 'OrderReference/ID', 'orderReference', PARTY_TEXT),
    seller: ublParty(r, find(root, 'AccountingSupplierParty'), 'seller'),
    buyer: ublParty(r, find(root, 'AccountingCustomerParty'), 'buyer'),
    payeeName: r.text(payee, 'PartyName/Name', 'payeeName', PARTY_TEXT),
    lines: r.limit(lines, INCOMING_MAX_LINES, 'lines').map((line, i) => ublLine(r, line, i)),
    adjustments: r
      .limit(all(root, 'AllowanceCharge'), 100, 'adjustments')
      .map((a, i) => ublAdjustment(r, a, `adjustments[${String(i)}]`)),
    vatGroups: r
      .limit(all(taxTotal, 'TaxSubtotal'), 100, 'vatGroups')
      .map((tax, i): IncomingVatGroup => {
        const at = `vatGroups[${String(i)}]`;
        return {
          category: r.text(tax, 'TaxCategory/ID', `${at}.category`, 10),
          rate: r.decimal(tax, 'TaxCategory/Percent', `${at}.rate`),
          taxable: r.decimal(tax, 'TaxableAmount', `${at}.taxable`),
          tax: r.decimal(tax, 'TaxAmount', `${at}.tax`),
          exemptionReason: r.text(tax, 'TaxCategory/TaxExemptionReason', `${at}.exemptionReason`),
        };
      }),
    totals: {
      lineTotal: total('LineExtensionAmount', 'lineTotal'),
      allowanceTotal: total('AllowanceTotalAmount', 'allowanceTotal'),
      chargeTotal: total('ChargeTotalAmount', 'chargeTotal'),
      taxExclusive: total('TaxExclusiveAmount', 'taxExclusive'),
      taxTotal: r.decimal(taxTotal, 'TaxAmount', 'totals.taxTotal'),
      taxInclusive: total('TaxInclusiveAmount', 'taxInclusive'),
      prepaid: total('PrepaidAmount', 'prepaid'),
      rounding: total('PayableRoundingAmount', 'rounding'),
      payable: total('PayableAmount', 'payable'),
    },
    accounts: means.flatMap((m, i) => {
      const found = account(
        r,
        i,
        find(m, 'PayeeFinancialAccount/ID'),
        find(m, 'PayeeFinancialAccount/FinancialInstitutionBranch/ID'),
        find(m, 'PayeeFinancialAccount/Name'),
      );
      return found ? [found] : [];
    }),
    paymentMeansCode: r.textOf(find(means[0], 'PaymentMeansCode'), 'paymentMeansCode', 10),
    paymentReference: r.text(means[0], 'PaymentID', 'paymentReference', PARTY_TEXT),
    paymentTerms: joined(
      all(root, 'PaymentTerms').map((t, i) => r.text(t, 'Note', i === 0 ? 'paymentTerms' : '')),
    ),
    notes: r
      .limit(all(root, 'Note'), 50, 'notes')
      .flatMap((n, i) => r.textOf(n, `notes[${String(i)}]`) ?? []),
  });
}

export function readIncomingInvoice(document: {
  readonly kind: IncomingRoot;
  readonly root: XmlElement;
}): IncomingInvoice {
  if (document.kind === 'cii') return readCii(document.root);
  return readUbl(document.root, document.kind === 'ubl-credit-note');
}
