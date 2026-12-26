import { INCOMING_MAX_XML_BYTES } from '@durchschlag/core';

import { parseXml, type XmlElement } from '../safe-xml.js';

// The first thing that happens to the XML of a received invoice (ADR-0021): size, character encoding, the hardened
// parser (no DTD, no entities, depth and element limits), and the question whether it is an invoice at all. Nothing
// else, and no validator, sees bytes this function refused.

export type IncomingXmlCode =
  'attachment_too_large' | 'xml_encoding' | 'xml_doctype' | 'xml_malformed' | 'not_an_invoice';

export type IncomingRoot = 'cii' | 'ubl-invoice' | 'ubl-credit-note';

export type IncomingXml =
  | {
      readonly ok: true;
      readonly kind: IncomingRoot;
      readonly root: XmlElement;
      /** The document as text, decoded by its declared encoding. */
      readonly text: string;
    }
  | { readonly ok: false; readonly code: IncomingXmlCode };

const ROOTS: Readonly<Record<string, IncomingRoot>> = {
  'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100 CrossIndustryInvoice': 'cii',
  'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2 Invoice': 'ubl-invoice',
  'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2 CreditNote': 'ubl-credit-note',
};

const startsWith = (bytes: Uint8Array, ...prefix: number[]): boolean =>
  prefix.every((b, i) => bytes[i] === b);

const fatal = (label: string, bytes: Uint8Array): string =>
  new TextDecoder(label, { fatal: true }).decode(bytes);

/**
 * The text of an XML document, or null for an encoding we do not read. Accepted: UTF-8 (with or without BOM),
 * UTF-16 with BOM, and declared ISO-8859-1, ISO-8859-15 and Windows-1252.
 */
export function decodeXml(bytes: Uint8Array): string | null {
  try {
    // UTF-32 (a UTF-16 LE BOM followed by two zero bytes, or the big-endian form).
    if (startsWith(bytes, 0xff, 0xfe, 0, 0) || startsWith(bytes, 0, 0, 0xfe, 0xff)) return null;
    if (startsWith(bytes, 0xff, 0xfe)) return fatal('utf-16le', bytes);
    if (startsWith(bytes, 0xfe, 0xff)) return fatal('utf-16be', bytes);
    const bom = startsWith(bytes, 0xef, 0xbb, 0xbf);
    const head = Buffer.from(bytes.subarray(bom ? 3 : 0, 256)).toString('latin1');
    const declared = /^<\?xml\s[^>]*?encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/
      .exec(head)?.[1]
      ?.toLowerCase();
    if (declared === undefined || declared === 'utf-8' || declared === 'us-ascii') {
      return fatal('utf-8', bytes);
    }
    if (bom) return null; // a UTF-8 BOM that declares something else
    if (declared === 'iso-8859-1') return Buffer.from(bytes).toString('latin1');
    if (declared === 'iso-8859-15' || declared === 'windows-1252') return fatal(declared, bytes);
    return null;
  } catch {
    return null;
  }
}

export function parseIncomingXml(bytes: Uint8Array): IncomingXml {
  if (bytes.byteLength > INCOMING_MAX_XML_BYTES) {
    return { ok: false, code: 'attachment_too_large' };
  }
  const text = decodeXml(bytes);
  if (text === null) return { ok: false, code: 'xml_encoding' };
  const parsed = parseXml(text);
  if (!parsed.ok) {
    return {
      ok: false,
      code: parsed.error.message.includes('document type declarations')
        ? 'xml_doctype'
        : 'xml_malformed',
    };
  }
  const root = parsed.value;
  const kind = ROOTS[`${root.uri} ${root.name}`];
  return kind ? { ok: true, kind, root, text } : { ok: false, code: 'not_an_invoice' };
}
