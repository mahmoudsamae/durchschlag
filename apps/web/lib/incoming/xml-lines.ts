import type { XmlLine } from '../review/xray-map';

// The received XML, broken into indented lines for the X-ray (ADR-0021). The text of every tag and value stays as
// received (prefixes, attributes, comments); only the white space between tags is laid out anew. Elements are
// numbered in document order, the numbers IncomingInvoice.sources refers to. Only for documents our parser accepted
// (no DTD). The download is the untouched file.

export const MAX_XML_LINES = 4000;

/** The BT number shown beside a field's line. */
const TERMS: Readonly<Record<string, string>> = {
  number: 'BT-1',
  issueDate: 'BT-2',
  typeCode: 'BT-3',
  currency: 'BT-5',
  dueDate: 'BT-9',
  buyerReference: 'BT-10',
  orderReference: 'BT-13',
  profile: 'BT-24',
  paymentTerms: 'BT-20',
  'seller.name': 'BT-27',
  'seller.vatId': 'BT-31',
  'seller.taxNumber': 'BT-32',
  'buyer.name': 'BT-44',
  'buyer.vatId': 'BT-48',
  deliveryDate: 'BT-72',
  paymentMeansCode: 'BT-81',
  paymentReference: 'BT-83',
  'accounts[0].iban': 'BT-84',
  'totals.lineTotal': 'BT-106',
  'totals.taxExclusive': 'BT-109',
  'totals.taxTotal': 'BT-110',
  'totals.taxInclusive': 'BT-112',
  'totals.payable': 'BT-115',
};

const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+/g;

const isStart = (token: string): boolean =>
  token.startsWith('<') &&
  !token.startsWith('</') &&
  !token.startsWith('<!') &&
  !token.startsWith('<?');

export function incomingXmlLines(
  xml: string,
  sources: Readonly<Record<string, number>>,
): { readonly lines: XmlLine[]; readonly truncated: boolean } {
  const fields = new Map<number, string[]>();
  for (const [field, element] of Object.entries(sources)) {
    fields.set(element, [...(fields.get(element) ?? []), field]);
  }
  const tokens = (xml.match(TOKEN) ?? []).filter((t) => t.trim() !== '');
  const lines: XmlLine[] = [];
  let depth = 0;
  let element = -1;
  for (let i = 0; i < tokens.length; i += 1) {
    if (lines.length >= MAX_XML_LINES) return { lines, truncated: true };
    const token = (tokens[i] ?? '').trim();
    if (token.startsWith('</')) {
      depth = Math.max(0, depth - 1);
      lines.push({ text: token, depth: depth * 2, paths: [] });
      continue;
    }
    if (!isStart(token)) {
      lines.push({ text: token, depth: depth * 2, paths: [] });
      continue;
    }
    element += 1;
    const paths = fields.get(element) ?? [];
    const bt = paths.map((p) => TERMS[p]).find((t) => t !== undefined);
    let text = token;
    if (!token.endsWith('/>')) {
      const next = tokens[i + 1] ?? '';
      const after = tokens[i + 2] ?? '';
      if (next.startsWith('</')) {
        text += next.trim();
        i += 1;
      } else if (!isStart(next) && after.startsWith('</')) {
        text += next.trim() + after.trim();
        i += 2;
      } else {
        depth += 1;
        lines.push({ text, depth: (depth - 1) * 2, paths, ...(bt ? { bt } : {}) });
        continue;
      }
    }
    lines.push({ text, depth: depth * 2, paths, ...(bt ? { bt } : {}) });
  }
  return { lines, truncated: false };
}
