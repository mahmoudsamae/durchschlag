import type { Invoice, InvoiceLine, Totals, VatBreakdown, VatInfo } from './contracts.js';
import {
  formatVatRate,
  parsePrice,
  parseQuantity,
  parseVatRate,
  type VatRate,
  ZERO_VAT_RATE,
} from './decimal.js';
import { addCents, type Cents, lineNetCents, subCents, sumCents, ZERO_CENTS } from './money.js';
import type { Result } from './result.js';
import { VAT_CATEGORY_CODES, type VatCategoryCode, vatAmountCents } from './vat.js';

// Document totals BT-106 .. BT-115 and the VAT breakdown (BG-23).
// Rule sources: official XRechnung validator configuration, see ADR-0007.

function must<T>(r: Result<T, unknown>, what: string): T {
  if (!r.ok) throw new RangeError(`invalid ${what}: parse the invoice with InvoiceSchema first`);
  return r.value;
}

const rateOf = (vat: VatInfo): VatRate | undefined =>
  vat.rate === undefined ? undefined : must(parseVatRate(vat.rate), 'VAT rate');

/**
 * Invoice line net amount (BT-131) = quantity x price, rounded once to cents (ties away from zero),
 * minus line allowances (BT-136) plus line charges (BT-141).
 */
export function lineNetAmount(line: InvoiceLine): Cents {
  const gross = lineNetCents(
    must(parseQuantity(line.quantity), 'quantity'),
    must(parsePrice(line.unitPrice), 'price'),
  );
  return addCents(
    subCents(gross, sumCents(line.allowances.map((a) => a.amount))),
    sumCents(line.charges.map((c) => c.amount)),
  );
}

interface Group {
  readonly category: VatCategoryCode;
  readonly rate: VatRate | undefined;
  taxable: Cents;
}

/** Category O has no rate. Every other category is grouped by its rate; a missing rate counts as 0 (checks report it). */
function groupKey(
  category: VatCategoryCode,
  rate: VatRate | undefined,
): { key: string; rate: VatRate | undefined } {
  const effective = category === 'O' ? undefined : (rate ?? ZERO_VAT_RATE);
  return {
    key: `${category}|${effective === undefined ? '' : effective.toString()}`,
    rate: effective,
  };
}

/**
 * Computes all document totals from a validated invoice.
 * - VAT is rounded once per VAT category and rate (BR-CO-17), not per line.
 * - Taxable amount per breakdown = sum of line net amounts + charges - allowances of that category and rate
 *   (BR-S-08, BR-Z-08, BR-E-08, BR-AE-08, BR-IC-08, BR-G-08, BR-O-08).
 * Throws RangeError if any amount leaves the safe integer range.
 */
export function computeTotals(invoice: Invoice): Totals {
  const groups = new Map<string, Group>();
  const add = (vat: VatInfo, amount: Cents): void => {
    const { key, rate } = groupKey(vat.category, rateOf(vat));
    const group = groups.get(key) ?? { category: vat.category, rate, taxable: ZERO_CENTS };
    group.taxable = addCents(group.taxable, amount);
    groups.set(key, group);
  };

  const lineNets = invoice.lines.map(lineNetAmount);
  invoice.lines.forEach((line, i) => {
    add(line.vat, lineNets[i] ?? ZERO_CENTS);
  });
  for (const a of invoice.allowances) add(a.vat, subCents(ZERO_CENTS, a.amount));
  for (const c of invoice.charges) add(c.vat, c.amount);

  const lineTotal = sumCents(lineNets); // BT-106
  const allowanceTotal = sumCents(invoice.allowances.map((a) => a.amount)); // BT-107
  const chargeTotal = sumCents(invoice.charges.map((c) => c.amount)); // BT-108
  const taxExclusive = addCents(subCents(lineTotal, allowanceTotal), chargeTotal); // BT-109

  const vat: VatBreakdown[] = [...groups.values()]
    .sort(
      (a, b) =>
        VAT_CATEGORY_CODES.indexOf(a.category) - VAT_CATEGORY_CODES.indexOf(b.category) ||
        Number((a.rate ?? -1n) - (b.rate ?? -1n)),
    )
    .map((g) => {
      const exemption = invoice.exemptions.find((e) => e.category === g.category);
      return {
        category: g.category,
        ...(g.rate === undefined ? {} : { rate: formatVatRate(g.rate) }),
        taxable: g.taxable,
        tax: g.rate === undefined ? ZERO_CENTS : vatAmountCents(g.taxable, g.rate),
        ...(exemption?.code === undefined ? {} : { exemptionReasonCode: exemption.code }),
        ...(exemption?.text === undefined ? {} : { exemptionReason: exemption.text }),
      };
    });

  const taxTotal = sumCents(vat.map((b) => b.tax)); // BT-110
  const taxInclusive = addCents(taxExclusive, taxTotal); // BT-112
  const prepaid = invoice.prepaid ?? ZERO_CENTS; // BT-113
  const roundingAmount = invoice.roundingAmount ?? ZERO_CENTS; // BT-114
  const payable = addCents(subCents(taxInclusive, prepaid), roundingAmount); // BT-115

  return {
    lineTotal,
    allowanceTotal,
    chargeTotal,
    taxExclusive,
    taxTotal,
    taxInclusive,
    prepaid,
    roundingAmount,
    payable,
    vat,
  };
}
