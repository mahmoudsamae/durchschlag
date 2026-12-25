import type { DraftXmlResult } from '../../../../lib/review/server';
import type { ValidationResult } from '../../../../lib/review/validate';
import type { RememberResult } from '../../../../lib/intake/template';
import type { SaveBuyerResult } from '../../../../lib/invoices/customer-commands';
import type { CustomerChoice } from '../../../../lib/review/customer';
import type { ConfirmResult } from '../../../../lib/invoices/commands';

// The server actions a review screen talks to. The demo's (./actions.ts) work in the demo tenant; a real company's
// (app/invoices/[id]/actions.ts) work in the session's tenant and add the confirm step (ADR-0017). The screen is the
// same; which actions it gets is decided by the page that renders it.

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
  /** Present for a real company only: the review is confirmed and the validation job is queued. */
  readonly confirm?: (id: string, form: unknown) => Promise<ConfirmResult | Denied>;
  /** Present for a real company only: the customer register (ADR-0020). */
  readonly customers?: {
    readonly search: (query: string) => Promise<readonly CustomerChoice[] | Denied>;
    readonly saveBuyer: (id: string, form: unknown) => Promise<SaveBuyerResult | Denied>;
  };
}
