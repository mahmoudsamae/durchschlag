import { customerMatchKey } from './customers.js';
import type { IncomingInvoice, IncomingWarning } from './incoming.js';
import { isValidIban, normalizeIban } from './payment.js';
import { normalizeVatId } from './tax-ids.js';

// Plausibility and fraud checks on a received invoice (ADR-0021). They warn a person and never block, correct or
// trust anything. Judged once, against what was known when the invoice arrived.

export interface IncomingContext {
  /** Invoices of this seller received before. */
  readonly previousCount: number;
  /** The accounts of the newest earlier invoice that named any, separated by spaces. */
  readonly lastIbans: string | null;
  /** Of the newest earlier one without a bank warning, or whose bank details a person confirmed. */
  readonly trustedIbans: string | null;
  /** An earlier invoice of this seller has the same number. */
  readonly sameNumber: boolean;
  /** This company, from its master data. Null while none is stored. */
  readonly company: { readonly name: string; readonly vatId: string | null } | null;
  /** XML attachments of the PDF besides the invoice. */
  readonly extraAttachments: number;
}

const short = (value: string): string => (value.length > 300 ? `${value.slice(0, 299)}…` : value);

/** The accounts of an invoice as one comparable value: canonical, sorted, separated by spaces. */
export function incomingIbans(invoice: Pick<IncomingInvoice, 'accounts'>): string | null {
  const ibans = [...new Set(invoice.accounts.map((a) => normalizeIban(a.iban)))].sort().join(' ');
  return ibans === '' ? null : ibans.slice(0, 400);
}

/**
 * The accounts named now that a known set does not have. Comparing with the last invoice alone would be quiet on
 * the second fraudulent one, so the trusted set counts too.
 */
function unknownAccounts(current: string, known: readonly (string | null)[]): string | null {
  for (const set of known) {
    if (set === null) continue;
    const have = new Set(set.split(' '));
    if (current.split(' ').some((iban) => !have.has(iban))) return set;
  }
  return null;
}

/**
 * Factur-X / ZUGFeRD MINIMUM and BASIC-WL: no invoice lines, not EN 16931. That they do not count as e-invoices is
 * [VERIFY] (docs/compliance-de.md, session 9).
 */
const INCOMPLETE_PROFILE = /^urn:(?:factur-x\.eu:1p0|zugferd\.de:2p0):(?:minimum|basicwl)$/i;

export function incomingWarnings(
  invoice: IncomingInvoice,
  context: IncomingContext,
): IncomingWarning[] {
  const out: IncomingWarning[] = [];
  const ibans = incomingIbans(invoice);

  if (INCOMPLETE_PROFILE.test(invoice.profile ?? '')) out.push({ code: 'profile_incomplete' });

  const known =
    ibans === null ? null : unknownAccounts(ibans, [context.trustedIbans, context.lastIbans]);
  if (ibans !== null && known !== null) {
    out.push({ code: 'bank_changed', detail: { previous: short(known), current: short(ibans) } });
  }
  const invalid = invoice.accounts.map((a) => a.iban).filter((iban) => !isValidIban(iban));
  if (invalid.length > 0) {
    out.push({ code: 'iban_invalid', detail: { iban: short(invalid.join(' ')) } });
  }
  if (context.previousCount === 0) out.push({ code: 'first_from_seller' });
  if (context.sameNumber) out.push({ code: 'possible_duplicate' });

  const seller = invoice.seller.name ?? '';
  const payee = invoice.payeeName;
  if (payee !== null && customerMatchKey(payee) !== customerMatchKey(seller)) {
    out.push({ code: 'payee_differs', detail: { payee: short(payee) } });
  }

  const { company } = context;
  if (company) {
    const buyer = invoice.buyer.name ?? '';
    if (customerMatchKey(buyer) !== customerMatchKey(company.name)) {
      out.push({ code: 'buyer_name_differs', detail: { buyer: short(buyer) } });
    }
    const theirs = normalizeVatId(invoice.buyer.vatId ?? '');
    const ours = normalizeVatId(company.vatId ?? '');
    if (theirs !== '' && ours !== '' && theirs !== ours) {
      out.push({ code: 'buyer_vat_differs', detail: { vatId: short(theirs) } });
    }
  }
  if (context.extraAttachments > 0) out.push({ code: 'extra_attachments' });
  return out;
}
