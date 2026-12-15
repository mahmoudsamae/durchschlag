import { computeTotals, type Invoice, type Totals } from '@durchschlag/core';
import { FormatFactoryService, InvoiceService, type Logger } from '@e-invoice-eu/core';

import { type EInvoiceFormat, FORMAT_SPECS } from './formats.js';
import { type MappingOptions, toLibraryInput } from './mapping.js';

// XML generation. The library's warnings quote invoice values, so its logger stays silent; a failure comes back as
// an error value with the library's message, which names fields, not amounts.

const silent: Logger = { log: () => undefined, warn: () => undefined, error: () => undefined };
const invoiceService = new InvoiceService(silent);
const formatFactory = new FormatFactoryService();

export interface XmlError {
  readonly kind: 'xml';
  readonly message: string;
}

/**
 * The library throws an ajv error object when its JSON schema rejects the input. Only paths and keywords go into
 * the message: ajv's `params` can echo values of the invoice.
 */
function describe(e: unknown): string {
  const errors = (e as { errors?: unknown } | null)?.errors;
  if (Array.isArray(errors)) {
    const parts = errors
      .slice(0, 10)
      .map(
        (x: { instancePath?: unknown; keyword?: unknown }) =>
          `${String(x.instancePath)} (${String(x.keyword)})`,
      );
    return `library schema rejected the input: ${parts.join('; ')}`;
  }
  return e instanceof Error ? e.message : String(e);
}

/** The library's own CustomizationID for a format (asserted equal to FORMAT_SPECS in the tests). */
export const libraryCustomizationId = (format: EInvoiceFormat): string =>
  formatFactory.info(FORMAT_SPECS[format].library).customizationID;

/**
 * Generates the CII XML of `invoice` for `format`. `totals` defaults to `computeTotals(invoice)`; only the rule
 * cross-check passes other totals, to produce deliberately broken documents.
 */
export async function generateXml(
  invoice: Invoice,
  format: EInvoiceFormat,
  options: MappingOptions = {},
  totals: Totals = computeTotals(invoice),
): Promise<{ ok: true; value: string } | { ok: false; error: XmlError }> {
  try {
    const out = await invoiceService.generate(toLibraryInput(invoice, totals, format, options), {
      format: FORMAT_SPECS[format].library,
      lang: 'de-de',
    });
    if (typeof out !== 'string')
      return { ok: false, error: { kind: 'xml', message: 'expected XML text' } };
    return { ok: true, value: out };
  } catch (e) {
    return { ok: false, error: { kind: 'xml', message: describe(e) } };
  }
}
