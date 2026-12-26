'use server';

import { createCustomer, setCustomerArchived, updateCustomer } from '@durchschlag/db';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { inTenant } from '../../lib/auth/context';
import { memberOrRedirect } from '../../lib/auth/guard';
import {
  parseCustomerForm,
  type CustomerErrors,
  type CustomerValues,
} from '../../lib/customers/form';

// The customer register (ADR-0020). Owner and member write, the advisor reads; row level security repeats it in the
// database. The company is the session's: an id from the form only ever finds a customer of that company. Every change
// is written to the audit chain by a database trigger (migration 0019), with field names and no values.

export type CustomerState =
  | { readonly status: 'idle' }
  | { readonly status: 'saved'; readonly values: CustomerValues }
  | { readonly status: 'error'; readonly errors: CustomerErrors; readonly values: CustomerValues };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function saveCustomerAction(
  _previous: CustomerState,
  formData: FormData,
): Promise<CustomerState> {
  const member = await memberOrRedirect('customer.write', '/customers');
  const id = formData.get('id');
  const parsed = parseCustomerForm(formData);
  if (!parsed.ok) return { status: 'error', errors: parsed.errors, values: parsed.values };

  if (typeof id !== 'string' || id === '') {
    const created = await inTenant(member, (tx) => createCustomer(tx, parsed.customer));
    revalidatePath('/customers');
    redirect(`/customers/${created}?notice=saved`);
  }
  const changed =
    UUID.test(id) && (await inTenant(member, (tx) => updateCustomer(tx, id, parsed.customer)));
  if (!changed) redirect('/customers?notice=not-found');
  revalidatePath('/customers');
  revalidatePath(`/customers/${id}`);
  return { status: 'saved', values: parsed.values };
}

export async function archiveCustomerAction(formData: FormData): Promise<void> {
  const member = await memberOrRedirect('customer.write', '/customers');
  const id = formData.get('id');
  const archived = formData.get('archived') === 'true';
  if (typeof id !== 'string' || !UUID.test(id)) redirect('/customers?notice=not-found');
  const changed = await inTenant(member, (tx) => setCustomerArchived(tx, id, archived));
  if (!changed) redirect('/customers?notice=not-found');
  revalidatePath('/customers');
  revalidatePath(`/customers/${id}`);
  redirect(`/customers/${id}?notice=saved`);
}
