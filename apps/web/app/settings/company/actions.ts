'use server';

import { getMasterData, saveMasterData } from '@durchschlag/db';
import { revalidatePath } from 'next/cache';

import { inTenant, requireFresh } from '../../../lib/auth/context';
import { memberOrRedirect } from '../../../lib/auth/guard';
import {
  paymentChanged,
  parseCompanyForm,
  type CompanyErrors,
  type CompanyValues,
} from '../../../lib/settings/company-form';

// Saving the master data (owner only). IBAN and BIC are what a fraudster changes, so changing them needs a sign-in
// within the last 15 minutes; otherwise a fresh link is sent and nothing is saved. Every change of them is logged by a
// database trigger with both values masked except the last four characters (migration 0009).

export type CompanyState =
  | { readonly status: 'idle' }
  | { readonly status: 'saved'; readonly values: CompanyValues }
  | { readonly status: 'step-up' | 'demo'; readonly values: CompanyValues }
  | { readonly status: 'error'; readonly errors: CompanyErrors; readonly values: CompanyValues };

export async function saveCompanyAction(
  _previous: CompanyState,
  formData: FormData,
): Promise<CompanyState> {
  const member = await memberOrRedirect('masterData.write', '/settings/company');
  const parsed = parseCompanyForm(formData);
  if (!parsed.ok) return { status: 'error', errors: parsed.errors, values: parsed.values };

  const stored = await inTenant(member, (tx) => getMasterData(tx));
  if (paymentChanged(stored, parsed.master)) {
    const step = await requireFresh(member, '/settings/company');
    if (!step.ok) return { status: step.reason, values: parsed.values };
  }
  await inTenant(member, (tx) => saveMasterData(tx, parsed.master));
  // The page was rendered before the save: render it again, and show what was saved.
  revalidatePath('/settings/company');
  return { status: 'saved', values: parsed.values };
}
