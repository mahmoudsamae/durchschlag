import { computeTotals, type Invoice } from '@durchschlag/core';

import type { EInvoiceFormat } from './formats.js';
import type { MappingOptions } from './mapping.js';

// Rules that depend on the target format or on data outside the core invoice. ADR-0007 left the XRechnung BR-DE
// rules (other than BR-DE-1) to this package. Each rule id below was confirmed against KoSIT with a broken invoice
// (rule-crosscheck.services.test.ts). KoSIT stays the final judge; these only stop a doomed request early with a
// message that says what to fix.
// DS-* are product rules of Durchschlag, not EN 16931 or XRechnung rules: KoSIT accepts these documents, but they
// would be legally or semantically wrong (ADR-0007, "Credit notes and Storno").

export type FormatRuleId =
  'BR-02' | 'BR-DE-2' | 'BR-DE-10' | 'BR-DE-11' | 'BR-DE-15' | 'DS-381-REF' | 'DS-381-SIGN';

export interface FormatFinding {
  readonly ruleId: FormatRuleId;
  readonly severity: 'error';
  readonly path: string;
  readonly message: { readonly de: string; readonly en: string };
}

export function checkFormat(
  invoice: Invoice,
  format: EInvoiceFormat,
  options: MappingOptions,
): FormatFinding[] {
  const out: FormatFinding[] = [];
  const add = (ruleId: FormatRuleId, path: string, de: string, en: string) => {
    out.push({ ruleId, severity: 'error', path, message: { de, en } });
  };

  // BR-02 (both formats): the number is assigned at finalization (ADR-0005); a draft cannot become an e-invoice.
  if (invoice.number === undefined) {
    add(
      'BR-02',
      'number',
      'Die Rechnungsnummer (BT-1) fehlt. Sie wird beim Festschreiben vergeben.',
      'The invoice number (BT-1) is missing. It is assigned at finalization.',
    );
  }
  if (invoice.documentType === '381') {
    // § 31 Abs. 5 UStDV: a correcting document must refer specifically and unambiguously to the invoice.
    if (invoice.precedingInvoice === undefined) {
      add(
        'DS-381-REF',
        'precedingInvoice',
        'Eine Rechnungskorrektur (381) muss die ursprüngliche Rechnung nennen (BT-25, § 31 Abs. 5 UStDV).',
        'A credit note (381) must name the invoice it corrects (BT-25, § 31 (5) UStDV).',
      );
    }
    // 381 already means "credit"; negative amounts would turn it back into a debit (double negation).
    if (computeTotals(invoice).taxInclusive < 0) {
      add(
        'DS-381-SIGN',
        'documentType',
        'Eine Rechnungskorrektur (381) wird mit positiven Beträgen ausgestellt; der Typ 381 sagt bereits „Korrektur“.',
        'A credit note (381) carries positive amounts; the type code makes it a credit.',
      );
    }
  }
  if (format !== 'xrechnung') return out;

  if (invoice.buyerReference === undefined) {
    add(
      'BR-DE-15',
      'buyerReference',
      'XRechnung verlangt eine Käuferreferenz (BT-10), bei Behörden die Leitweg-ID.',
      'XRechnung requires a buyer reference (BT-10); for public buyers, the Leitweg-ID.',
    );
  }
  if (options.sellerContact === undefined) {
    add(
      'BR-DE-2',
      'sellerContact',
      'XRechnung verlangt einen Ansprechpartner des Verkäufers mit Name, Telefon und E-Mail (BG-6). Bitte in den Stammdaten ergänzen.',
      'XRechnung requires a seller contact with name, phone and email (BG-6). Add it to the master data.',
    );
  }
  // A deliver-to country (needed for K, BR-IC-12) creates the DELIVER TO ADDRESS group (BG-15), and XRechnung then
  // requires its city and post code. The core contract does not carry those yet, so this cannot be produced.
  if (invoice.delivery?.country !== undefined) {
    const de =
      'XRechnung verlangt zur Lieferanschrift (BG-15) Ort und Postleitzahl; erfasst ist nur das Lieferland.';
    const en =
      'XRechnung requires city and post code for a deliver-to address (BG-15); only the country is recorded.';
    add('BR-DE-10', 'delivery.country', de, en);
    add('BR-DE-11', 'delivery.country', de, en);
  }
  return out;
}
