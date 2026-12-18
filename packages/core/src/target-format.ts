// Which formats an invoice is produced in (ADR-0017). ZUGFeRD (EN 16931 profile) is the default and always available.
// XRechnung is an addition: offered when the buyer has an email address and a buyer reference (the two things the
// XRechnung rules ask of the buyer's side), and REQUIRED when the buyer reference is a Leitweg-ID, which is what public
// buyers give. Whether a Leitweg-ID makes XRechnung mandatory in law is **[VERIFY]**; the product follows the practice
// that a public buyer's reference is a Leitweg-ID and expects XRechnung there (docs/compliance-de.md, section 1).

/** Leitweg-ID shape: coarse address (2 to 12 digits), optional fine address (up to 30 letters or digits), check digits. */
const LEITWEG = /^\d{2,12}(-[0-9A-Za-z]{1,30})?-\d{2}$/;

export const isLeitwegId = (reference: string | undefined): boolean =>
  reference !== undefined && LEITWEG.test(reference.trim());

export type XRechnungOffer = 'required' | 'offered' | 'unavailable';

export function xrechnungOffer(input: {
  readonly buyerReference: string | undefined;
  readonly buyerEmail: string | undefined;
}): XRechnungOffer {
  if (isLeitwegId(input.buyerReference)) return 'required';
  const has = (v: string | undefined): boolean => v !== undefined && v.trim() !== '';
  return has(input.buyerReference) && has(input.buyerEmail) ? 'offered' : 'unavailable';
}

/** The decision: required means yes, offered follows the reviewer's choice, unavailable means no. */
export const wantsXrechnung = (offer: XRechnungOffer, requested: boolean): boolean =>
  offer === 'required' || (offer === 'offered' && requested);
