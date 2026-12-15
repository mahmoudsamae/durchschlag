// The X-ray's link between the review form and the EN 16931 CII XML: every XML line that carries a value the reviewer
// can see gets its Business Term (BT-…) and the form paths it belongs to. Pure, so it is unit-tested against the
// golden files of packages/einvoice. It reads the pretty-printed XML of @e-invoice-eu/core (one element per line);
// it is not a general XML parser and never needs to be one: the input is always our own generated document.

export interface XmlLine {
  /** The line as generated, with its leading tabs. */
  readonly text: string;
  readonly depth: number;
  /** Business Term(s) of the value on this line, e.g. "BT-129 · BT-130". */
  readonly bt?: string;
  /** Form paths this line belongs to (see lib/review/model.ts), e.g. ["lines[1].quantity", "lines[1].unitCode"]. */
  readonly paths: readonly string[];
}

interface Mapping {
  readonly bt: string;
  readonly paths: readonly string[];
}

const LEAF = /^<([\w:.-]+)([^>]*)>(.*)<\/\1>$/;
const SELF_CLOSING = /^<([\w:.-]+)[^>]*\/>$/;
const OPEN = /^<([\w:.-]+)[^>]*>$/;
const CLOSE = /^<\/([\w:.-]+)>$/;

const local = (qname: string): string => qname.slice(qname.indexOf(':') + 1);

interface Counters {
  line: number;
  allowance: number;
  charge: number;
  /** Kind of the document-level allowance/charge being read, known once its indicator line was seen. */
  adjustment: 'allowances' | 'charges' | undefined;
}

const SUMMATION: Readonly<Record<string, Mapping>> = {
  LineTotalAmount: { bt: 'BT-106', paths: ['printed.lineTotal'] },
  AllowanceTotalAmount: { bt: 'BT-107', paths: [] },
  ChargeTotalAmount: { bt: 'BT-108', paths: [] },
  TaxBasisTotalAmount: { bt: 'BT-109', paths: ['printed.taxExclusive'] },
  TaxTotalAmount: { bt: 'BT-110', paths: ['printed.taxTotal'] },
  GrandTotalAmount: { bt: 'BT-112', paths: ['printed.taxInclusive'] },
  DuePayableAmount: { bt: 'BT-115', paths: ['printed.payable'] },
};

const BUYER_ADDRESS: Readonly<Record<string, Mapping>> = {
  LineOne: { bt: 'BT-50', paths: ['buyer.street'] },
  PostcodeCode: { bt: 'BT-53', paths: ['buyer.postalCode'] },
  CityName: { bt: 'BT-52', paths: ['buyer.city'] },
  CountryID: { bt: 'BT-55', paths: ['buyer.country'] },
};

/** The mapping of one value line, from the names of its ancestors (local names, outermost first). */
function mappingFor(
  stack: readonly string[],
  name: string,
  value: string,
  n: Counters,
): Mapping | undefined {
  const parent = stack.at(-1);
  const inside = (s: string): boolean => stack.includes(s);

  if (parent === 'GuidelineSpecifiedDocumentContextParameter' && name === 'ID') {
    return { bt: 'BT-24', paths: [] };
  }
  if (parent === 'ExchangedDocument') {
    if (name === 'ID') return { bt: 'BT-1', paths: ['number'] };
    if (name === 'TypeCode') return { bt: 'BT-3', paths: ['documentType'] };
  }
  if (inside('ExchangedDocument') && parent === 'IssueDateTime') {
    return { bt: 'BT-2', paths: ['issueDate'] };
  }

  if (inside('IncludedSupplyChainTradeLineItem')) {
    const at = `lines[${String(n.line)}]`;
    if (parent === 'SpecifiedTradeProduct' && name === 'Name') {
      return { bt: 'BT-153', paths: [`${at}.name`] };
    }
    if (parent === 'NetPriceProductTradePrice' && name === 'ChargeAmount') {
      return { bt: 'BT-146', paths: [`${at}.unitPrice`] };
    }
    if (name === 'BilledQuantity') {
      return { bt: 'BT-129 · BT-130', paths: [`${at}.quantity`, `${at}.unitCode`] };
    }
    if (parent === 'ApplicableTradeTax' && name === 'CategoryCode') {
      return { bt: 'BT-151', paths: [`${at}.category`] };
    }
    if (parent === 'ApplicableTradeTax' && name === 'RateApplicablePercent') {
      return { bt: 'BT-152', paths: [`${at}.vatRate`] };
    }
    if (name === 'LineTotalAmount') return { bt: 'BT-131', paths: [] };
    return undefined;
  }

  if (parent === 'ApplicableHeaderTradeAgreement' && name === 'BuyerReference') {
    return { bt: 'BT-10', paths: ['buyerReference'] };
  }
  if (parent === 'SellerTradeParty' && name === 'Name') return { bt: 'BT-27', paths: ['seller'] };
  if (inside('BuyerTradeParty')) {
    if (parent === 'BuyerTradeParty' && name === 'Name') {
      return { bt: 'BT-44', paths: ['buyer.name'] };
    }
    if (parent === 'PostalTradeAddress') return BUYER_ADDRESS[name];
    if (parent === 'SpecifiedTaxRegistration' && name === 'ID') {
      return { bt: 'BT-48', paths: ['buyer.vatId'] };
    }
    if (parent === 'URIUniversalCommunication' && name === 'URIID') {
      return { bt: 'BT-49', paths: ['buyer.email'] };
    }
    return undefined;
  }
  if (inside('ActualDeliverySupplyChainEvent') && name === 'DateTimeString') {
    return { bt: 'BT-72', paths: ['deliveryDate'] };
  }
  if (inside('DueDateDateTime') && name === 'DateTimeString') {
    return { bt: 'BT-9', paths: ['dueDate'] };
  }

  if (inside('SpecifiedTradeAllowanceCharge') && inside('ApplicableHeaderTradeSettlement')) {
    if (name === 'Indicator') {
      n.adjustment = value === 'true' ? 'charges' : 'allowances';
      if (n.adjustment === 'charges') n.charge += 1;
      else n.allowance += 1;
      return undefined;
    }
    const list = n.adjustment;
    if (list === undefined) return undefined;
    const charge = list === 'charges';
    const at = `${list}[${String((charge ? n.charge : n.allowance) - 1)}]`;
    if (name === 'ActualAmount') return { bt: charge ? 'BT-99' : 'BT-92', paths: [`${at}.amount`] };
    if (name === 'Reason') return { bt: charge ? 'BT-104' : 'BT-97', paths: [`${at}.reason`] };
    if (parent === 'CategoryTradeTax' && name === 'CategoryCode') {
      return { bt: charge ? 'BT-102' : 'BT-95', paths: [`${at}.category`] };
    }
    if (parent === 'CategoryTradeTax' && name === 'RateApplicablePercent') {
      return { bt: charge ? 'BT-103' : 'BT-96', paths: [`${at}.vatRate`] };
    }
    return undefined;
  }
  if (parent === 'ApplicableTradeTax' && name === 'ExemptionReason') {
    return { bt: 'BT-120', paths: ['exemptionText'] };
  }
  if (parent === 'SpecifiedTradeSettlementHeaderMonetarySummation') return SUMMATION[name];
  return undefined;
}

/** Splits the generated XML into lines and annotates each value line with its BT and form paths. */
export function annotateXml(xml: string): XmlLine[] {
  const stack: string[] = [];
  const n: Counters = { line: -1, allowance: 0, charge: 0, adjustment: undefined };
  return xml
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((text) => text.trim() !== '')
    .map((text): XmlLine => {
      const t = text.trim();
      const depth = text.length - text.trimStart().length;
      const close = CLOSE.exec(t);
      if (close) {
        const name = local(close[1] ?? '');
        stack.pop();
        if (name === 'SpecifiedTradeAllowanceCharge') n.adjustment = undefined;
        return { text, depth, paths: [] };
      }
      const leaf = LEAF.exec(t);
      if (leaf) {
        const m = mappingFor(stack, local(leaf[1] ?? ''), leaf[3] ?? '', n);
        return m ? { text, depth, bt: m.bt, paths: m.paths } : { text, depth, paths: [] };
      }
      if (SELF_CLOSING.test(t) || t.startsWith('<?')) return { text, depth, paths: [] };
      const open = OPEN.exec(t);
      if (open) {
        const name = local(open[1] ?? '');
        if (name === 'IncludedSupplyChainTradeLineItem') n.line += 1;
        stack.push(name);
      }
      return { text, depth, paths: [] };
    });
}

/** The first line index for a form path, or -1. */
export const lineOf = (lines: readonly XmlLine[], path: string): number =>
  lines.findIndex((l) => l.paths.includes(path));
