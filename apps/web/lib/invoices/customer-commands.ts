import {
  createCustomer,
  findCustomerMatch,
  getCustomer,
  listCustomers,
  type Tx,
} from '@durchschlag/db';

import { customerFromReview } from '../customers/from-review';
import { type CustomerChoice, toChoice } from '../review/customer';
import { parseReviewForm } from '../review/form-schema';

// What the review screen does with the customer register (ADR-0020), as functions of a transaction. The server actions
// check the session and the role first; row level security repeats it.

const SEARCH_LIMIT = 10;

export async function searchCustomersCommand(tx: Tx, query: unknown): Promise<CustomerChoice[]> {
  const q = typeof query === 'string' ? query.slice(0, 100) : '';
  const page = await listCustomers(tx, { q, limit: SEARCH_LIMIT });
  return page.rows.map(toChoice);
}

export type SaveBuyerResult =
  | { readonly status: 'created' | 'exists'; readonly customer: CustomerChoice }
  | { readonly status: 'invalid'; readonly paths: readonly string[] };

/** Saves the buyer of the form as a customer, unless one already matches: then that one is offered instead. */
export async function saveBuyerCommand(tx: Tx, input: unknown): Promise<SaveBuyerResult> {
  const form = parseReviewForm(input);
  if (!form) return { status: 'invalid', paths: [] };
  const made = customerFromReview(form);
  if (!made.ok) return { status: 'invalid', paths: made.paths };
  const match = await findCustomerMatch(tx, {
    name: made.customer.name,
    postalCode: made.customer.address.postalCode,
    vatId: made.customer.vatId ?? '',
  });
  if (match) return { status: 'exists', customer: toChoice(match) };
  const id = await createCustomer(tx, made.customer);
  const stored = await getCustomer(tx, id);
  if (!stored) throw new Error('the customer just created is not there');
  return { status: 'created', customer: toChoice(stored) };
}

/**
 * The customer a confirmed review links: '' for none. An id must be an active customer of this company, or the one the
 * invoice already has (a correction keeps its customer even after it was archived). Undefined: refused.
 */
export async function linkedCustomer(
  tx: Tx,
  id: string,
  current: string | undefined,
): Promise<string | null | undefined> {
  if (id === '') return null;
  if (id === current) return id;
  const customer = await getCustomer(tx, id);
  return customer && !customer.archived ? customer.id : undefined;
}
