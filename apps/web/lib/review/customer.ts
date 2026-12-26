import { addDays, type SkontoLevel } from '@durchschlag/core';
import type { CustomerRecord } from '@durchschlag/db';

import { type ReviewForm, skontoForm, type SkontoForm } from './model';

// Taking buyer data from the customer register into the review (ADR-0020). Pure: `compareCustomer` lists what would
// change, `applyCustomer` changes exactly what the person chose and nothing else. Nothing is ever overwritten by
// itself, and nothing is read from the document here: the register is the other side of the comparison.

/** A customer as the review screen sees it. Only ever the company's own register. */
export interface CustomerChoice {
  readonly id: string;
  readonly name: string;
  readonly street: string;
  readonly postalCode: string;
  readonly city: string;
  readonly country: string;
  readonly vatId: string;
  readonly email: string;
  readonly buyerReference: string;
  readonly defaultFormat: 'zugferd' | 'xrechnung';
  readonly paymentDays: number | null;
  readonly paymentTerms: string;
  readonly skonto: readonly SkontoLevel[];
}

export const toChoice = (c: CustomerRecord): CustomerChoice => ({
  id: c.id,
  name: c.name,
  street: c.address.street,
  postalCode: c.address.postalCode,
  city: c.address.city,
  country: c.address.country,
  vatId: c.vatId ?? '',
  email: c.email ?? '',
  buyerReference: c.buyerReference ?? '',
  defaultFormat: c.defaultFormat,
  paymentDays: c.paymentDays,
  paymentTerms: c.paymentTerms ?? '',
  skonto: c.skonto,
});

const BUYER_KEYS = ['name', 'street', 'postalCode', 'city', 'country', 'vatId', 'email'] as const;

export type ProposalPath =
  | `buyer.${(typeof BUYER_KEYS)[number]}`
  | 'buyerReference'
  | 'dueDate'
  | 'paymentTerms'
  | 'skonto'
  | 'xrechnung';

export interface Proposal {
  readonly path: ProposalPath;
  /** What the form holds now (from the document, or typed). */
  readonly current: string;
  /** What the register says. Empty: the register knows nothing, so there is nothing to take. */
  readonly register: string;
  /** `add`: the field is empty. `differs`: the two disagree, the person decides. */
  readonly kind: 'add' | 'differs';
}

const same = (a: string, b: string): boolean =>
  a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The due date a customer's payment term gives this invoice, or ''. */
function dueDateFor(form: ReviewForm, customer: CustomerChoice): string {
  if (customer.paymentDays === null || !ISO_DATE.test(form.issueDate)) return '';
  try {
    return addDays(form.issueDate, customer.paymentDays);
  } catch {
    return '';
  }
}

/** The Skonto levels as one comparable text, "14/2;28/1". */
const skontoText = (levels: readonly SkontoForm[]): string =>
  levels
    .filter((l) => l.days.trim() !== '' || l.percent.trim() !== '')
    .map((l) => `${l.days.trim()}/${l.percent.trim()}`)
    .join(';');

/** Every field in which the form and the customer are not the same. */
export function compareCustomer(form: ReviewForm, customer: CustomerChoice): Proposal[] {
  const out: Proposal[] = [];
  const add = (path: ProposalPath, current: string, register: string): void => {
    if (same(current, register)) return;
    out.push({ path, current, register, kind: current.trim() === '' ? 'add' : 'differs' });
  };
  for (const key of BUYER_KEYS) add(`buyer.${key}`, form.buyer[key], customer[key]);
  if (customer.buyerReference !== '') {
    add('buyerReference', form.buyerReference, customer.buyerReference);
  }
  // Due date and format are defaults of the customer, proposed like everything else.
  const due = dueDateFor(form, customer);
  if (due !== '') add('dueDate', form.dueDate, due);
  if (customer.paymentTerms !== '') add('paymentTerms', form.paymentTerms, customer.paymentTerms);
  if (customer.skonto.length > 0) {
    add('skonto', skontoText(form.skonto), skontoText(skontoForm(customer.skonto)));
  }
  if (customer.defaultFormat === 'xrechnung' && !form.xrechnung) {
    out.push({ path: 'xrechnung', current: 'zugferd', register: 'xrechnung', kind: 'differs' });
  }
  return out;
}

/** The additions are preselected, the disagreements are not: keeping what is there needs no action. */
export const preselected = (proposals: readonly Proposal[]): Set<ProposalPath> =>
  new Set(proposals.filter((p) => p.kind === 'add').map((p) => p.path));

/** The chosen values written into the form, and the customer linked. Everything not chosen stays as it was. */
export function applyCustomer(
  form: ReviewForm,
  customer: CustomerChoice,
  take: ReadonlySet<ProposalPath>,
): ReviewForm {
  let next: ReviewForm = { ...form, customerId: customer.id };
  for (const p of compareCustomer(form, customer)) {
    // An empty register value never clears a field.
    if (!take.has(p.path) || p.register === '') continue;
    if (p.path === 'xrechnung') next = { ...next, xrechnung: true };
    else if (p.path === 'buyerReference') next = { ...next, buyerReference: p.register };
    else if (p.path === 'dueDate') next = { ...next, dueDate: p.register };
    else if (p.path === 'paymentTerms') next = { ...next, paymentTerms: p.register };
    else if (p.path === 'skonto') next = { ...next, skonto: skontoForm(customer.skonto) };
    else {
      const key = p.path.slice('buyer.'.length) as (typeof BUYER_KEYS)[number];
      next = { ...next, buyer: { ...next.buyer, [key]: p.register } };
    }
  }
  return next;
}

/** The value of a form path a proposal can write, as text. */
export function valueAt(form: ReviewForm, path: ProposalPath): string {
  if (path === 'xrechnung') return form.xrechnung ? 'xrechnung' : 'zugferd';
  if (path === 'skonto') return skontoText(form.skonto);
  if (path === 'buyerReference' || path === 'dueDate' || path === 'paymentTerms') {
    return form[path];
  }
  return form.buyer[path.slice('buyer.'.length) as (typeof BUYER_KEYS)[number]];
}
