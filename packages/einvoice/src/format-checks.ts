import { checkSkonto, computeTotals, type Invoice, type SkontoRuleId } from '@durchschlag/core';

import type { EInvoiceFormat } from './formats.js';
import type { MappingOptions } from './mapping.js';

// Rules that depend on the target format or on data outside the core invoice. ADR-0007 left the XRechnung BR-DE
// rules (other than BR-DE-1) to this package. Each rule id below was confirmed against KoSIT with a broken invoice
// (rule-crosscheck.services.test.ts). KoSIT stays the final judge; these only stop a doomed request early with a
// message that says what to fix.
// DS-* are product rules of Durchschlag, not EN 16931 or XRechnung rules: KoSIT accepts these documents, but they
// would be legally or semantically wrong (ADR-0007, "Credit notes and Storno").

export type FormatRuleId =
  | 'BR-02'
  | 'BR-DE-2'
  | 'BR-DE-10'
  | 'BR-DE-11'
  | 'BR-DE-15'
  | 'PEPPOL-EN16931-R010'
  | 'PEPPOL-EN16931-R020'
  | 'DS-381-REF'
  | 'DS-381-SIGN'
  | 'DS-PDFA-TERMS'
  | 'DS-SKONTO-TEXT'
  | SkontoRuleId;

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
  // DS-PDFA-TERMS (ZUGFeRD only): Gotenberg 9.11.0 leaves one PDF/A issue unfixed ("residual 1", ADR-0009 demands 0) when
  // the XML carries neither a due date nor payment terms (measured 2026-12-18, docs/evidence.md). Not a rule of the law
  // or of EN 16931: a product rule that turns a cryptic failure after finalization into a plain finding before it.
  if (
    format === 'zugferd' &&
    invoice.dueDate === undefined &&
    invoice.paymentTerms === undefined &&
    invoice.payment?.paymentTerms === undefined
  ) {
    add(
      'DS-PDFA-TERMS',
      'dueDate',
      'Bitte tragen Sie ein Fälligkeitsdatum ein. Ohne Fälligkeit oder Zahlungsbedingungen kann das ZUGFeRD-PDF nicht normgerecht erzeugt werden.',
      'Please enter a due date. Without a due date or payment terms the ZUGFeRD PDF cannot be produced to the standard.',
    );
  }
  // Skonto (both formats): our product rules, and no "#" in free text, where BT-20 would read it as an entry
  // (BR-DE-18). KoSIT does not check this for ZUGFeRD, so we do (ADR-0020).
  if (invoice.payment?.paymentTerms?.includes('#') === true && invoice.paymentTerms === undefined) {
    add(
      'DS-SKONTO-TEXT',
      'payment.paymentTerms',
      'Die Zahlungsbedingungen in den Stammdaten dürfen das Zeichen # nicht enthalten.',
      'The payment terms in the master data must not contain the character #.',
    );
  }
  for (const f of checkSkonto({
    skonto: invoice.skonto ?? [],
    documentType: invoice.documentType,
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    payable: computeTotals(invoice).payable,
  })) {
    add(f.ruleId, f.path, f.message.de, f.message.en);
  }
  if (format !== 'xrechnung') return out;

  // The electronic addresses of both parties (BT-34, BT-49) are mandatory in the XRechnung CIUS (PEPPOL rules R020 and
  // R010 of the KoSIT validator). They are the parties' email addresses in our contract.
  if (invoice.seller.email === undefined) {
    add(
      'PEPPOL-EN16931-R020',
      'seller.email',
      'XRechnung verlangt eine E-Mail-Adresse des Verkäufers (BT-34). Bitte in den Stammdaten ergänzen.',
      'XRechnung requires the seller email address (BT-34). Add it to the master data.',
    );
  }
  if (invoice.buyer.email === undefined) {
    add(
      'PEPPOL-EN16931-R010',
      'buyer.email',
      'XRechnung verlangt eine E-Mail-Adresse des Empfängers (BT-49). Bitte bei den Empfängerdaten ergänzen.',
      'XRechnung requires the buyer email address (BT-49). Add it to the buyer details.',
    );
  }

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
