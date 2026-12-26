import {
  checkLeitwegId,
  type Customer,
  CustomerSchema,
  isValidVatId,
  normalizeVatId,
} from '@durchschlag/core';

import type { ReviewForm } from '../review/model';

// "Als Kunde speichern" (ADR-0020): the buyer a person has reviewed becomes a customer. A value that does not pass the
// customer contract (a mistyped VAT identifier, say) is refused by name, not silently dropped.

export type FromReview =
  | { readonly ok: true; readonly customer: Customer }
  | { readonly ok: false; readonly paths: readonly string[] };

export function customerFromReview(form: ReviewForm): FromReview {
  const clean = (value: string): string => value.replace(/\s+/g, ' ').trim();
  const b = form.buyer;
  const vatId = clean(b.vatId);
  const email = clean(b.email);
  const reference = clean(form.buyerReference);
  // A Leitweg-ID only if the check digits say so and there is an email: anything else stays an own reference.
  const leitweg = checkLeitwegId(reference) === undefined && email !== '';
  const parsed = CustomerSchema.safeParse({
    name: clean(b.name),
    address: {
      street: clean(b.street),
      postalCode: clean(b.postalCode),
      city: clean(b.city),
      country: clean(b.country).toUpperCase(),
    },
    ...(vatId !== '' ? { vatId: isValidVatId(normalizeVatId(vatId)) ? vatId : 'invalid' } : {}),
    ...(email !== '' ? { email } : {}),
    ...(reference !== ''
      ? { buyerReference: reference, referenceKind: leitweg ? 'leitweg' : 'own' }
      : {}),
    defaultFormat: leitweg || form.xrechnung ? 'xrechnung' : 'zugferd',
    skonto: [],
  });
  return parsed.success
    ? { ok: true, customer: parsed.data }
    : { ok: false, paths: parsed.error.issues.map((i) => i.path.join('.')) };
}
