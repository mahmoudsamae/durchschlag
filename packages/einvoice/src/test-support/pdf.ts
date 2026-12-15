// Test support: just enough PDF reading to prove what Gotenberg embedded. Not a PDF parser; it inflates every stream
// and returns the one that is a CII invoice.
import { inflateSync } from 'node:zlib';

const latin1 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('latin1');

/** The embedded factur-x.xml, as bytes, or undefined if no stream holds a CII invoice. */
export function embeddedInvoiceXml(pdf: Uint8Array): Buffer | undefined {
  const text = latin1(pdf);
  const re = /stream\r?\n/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const start = m.index + m[0].length;
    const end = text.indexOf('endstream', start);
    if (end < 0) break;
    const raw = Buffer.from(pdf.subarray(start, end));
    for (const candidate of [raw, tryInflate(raw)]) {
      if (candidate?.includes('CrossIndustryInvoice') === true) {
        return trimEol(candidate);
      }
    }
  }
  return undefined;
}

function tryInflate(raw: Buffer): Buffer | undefined {
  try {
    return inflateSync(raw);
  } catch {
    return undefined;
  }
}

/** Uncompressed streams end with an EOL before `endstream`; inflated ones do not. */
function trimEol(b: Buffer): Buffer {
  let end = b.length;
  while (end > 0 && (b[end - 1] === 0x0a || b[end - 1] === 0x0d)) end -= 1;
  return b.subarray(0, end);
}

/** The PDF with its trailer /ID masked: Gotenberg generates a fresh document id per render. */
export function maskDocumentId(pdf: Uint8Array): string {
  return latin1(pdf).replace(/\/ID\s*\[\s*<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>\s*\]/g, '/ID [<masked>]');
}

export const pdfInfo = (pdf: Uint8Array) => {
  const text = latin1(pdf);
  return {
    pdfaPart: /pdfaid:part>(\d)</.exec(text)?.[1] ?? /pdfaid:part="(\d)"/.exec(text)?.[1],
    pdfaConformance:
      /pdfaid:conformance>([A-Z])</.exec(text)?.[1] ??
      /pdfaid:conformance="([A-Z])"/.exec(text)?.[1],
    facturxFile: /fx:DocumentFileName>([^<]+)</.exec(text)?.[1],
    facturxLevel: /fx:ConformanceLevel>([^<]+)</.exec(text)?.[1],
    afRelationship: /\/AFRelationship\s*\/(\w+)/.exec(text)?.[1],
    creationDate: /\/CreationDate\s*\(([^)]*)\)/.exec(text)?.[1],
  };
};
