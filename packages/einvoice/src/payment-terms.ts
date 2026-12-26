import { type Cents, type Invoice, skontoLine, skontoSentence } from '@durchschlag/core';

// The one place that builds BT-20 (payment terms), for the XML of both formats and for the invoice page (ADR-0020).
//
// Without Skonto: the invoice's own terms, or else the company default.
// With Skonto: one German sentence per level, then the invoice's own terms or else the due date without discount (the
// company default is not used: it may say "ohne Abzug" for a period in which Skonto is granted), then one
// "#SKONTO#" entry per level. BR-DE-18 wants a line break after every entry, the last one included.

export interface PaymentTerms {
  /** What a person reads. */
  readonly prose: readonly string[];
  /** The machine-readable entries; empty without Skonto. */
  readonly skontoLines: readonly string[];
}

const germanDate = (iso: string): string => iso.split('-').reverse().join('.');

export function paymentTerms(invoice: Invoice, payable: Cents): PaymentTerms {
  const own = invoice.paymentTerms;
  const levels = invoice.skonto ?? [];
  if (levels.length === 0) {
    const text = own ?? invoice.payment?.paymentTerms;
    return { prose: text === undefined ? [] : [text], skontoLines: [] };
  }
  const rest =
    own ??
    (invoice.dueDate === undefined
      ? undefined
      : `Zahlbar bis zum ${germanDate(invoice.dueDate)} ohne Abzug.`);
  return {
    prose: [
      ...levels.map((level) => skontoSentence(level, invoice.issueDate, payable)),
      ...(rest === undefined ? [] : [rest]),
    ],
    skontoLines: levels.map(skontoLine),
  };
}

/** The text of BT-20, or undefined when the invoice states no terms. */
export function paymentTermsNote(invoice: Invoice, payable: Cents): string | undefined {
  const { prose, skontoLines } = paymentTerms(invoice, payable);
  if (skontoLines.length > 0) return [...prose, ...skontoLines].map((line) => `${line}\n`).join('');
  return prose[0];
}
