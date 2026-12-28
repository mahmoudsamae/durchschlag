import type { DraftXmlResult } from '../../../lib/review/server';
import type { ValidationResult } from '../../../lib/review/validate';
import type { RememberResult } from '../../../lib/intake/template';
import type { SaveBuyerResult } from '../../../lib/invoices/customer-commands';
import type { CustomerChoice } from '../../../lib/review/customer';
import type { ConfirmResult } from '../../../lib/invoices/commands';

// The server actions a review screen talks to: those of the session's company (app/invoices/[id]/actions.ts, ADR-0017),
// or, in browser tests, those of the fixtures (app/styleguide/review/[id]/actions.ts), which cannot confirm.

/** An action refused because there is no session, the role may not, or the id is not the company's. */
export interface Denied {
  readonly status: 'forbidden' | 'not_found';
}

/** True for a refusal; narrows an answer to the real result. */
export const isDenied = (r: { readonly status: string }): r is Denied =>
  r.status === 'forbidden' || r.status === 'not_found';

export interface ReviewActions {
  readonly checkDraft: (id: string, form: unknown) => Promise<ValidationResult | Denied>;
  readonly rememberTemplate: (id: string, form: unknown) => Promise<RememberResult | Denied>;
  readonly xrayXml: (id: string, form: unknown) => Promise<DraftXmlResult | Denied>;
  /** Absent for the fixtures: the review is confirmed and the validation job is queued. */
  readonly confirm?: (id: string, form: unknown) => Promise<ConfirmResult | Denied>;
  /** Absent for the fixtures: the customer register (ADR-0020). */
  readonly customers?: {
    readonly search: (query: string) => Promise<readonly CustomerChoice[] | Denied>;
    readonly saveBuyer: (id: string, form: unknown) => Promise<SaveBuyerResult | Denied>;
  };
}
