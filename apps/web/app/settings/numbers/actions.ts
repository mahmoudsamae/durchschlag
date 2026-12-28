'use server';

import { markOnboarding, setRangePrefix, setRangeStart } from '@durchschlag/db';
import { revalidatePath } from 'next/cache';

import { inTenant } from '../../../lib/auth/context';
import { memberOrRedirect } from '../../../lib/auth/guard';

// Number ranges (ADR-0005, ADR-0017): the prefix of invoices and of corrections, and the number a year starts at.
// Owners only. The database refuses a change once a number of that range exists in the year (migration 0011), and
// takes the same lock as finalizing, so a change can never slip between "no number yet" and "the first number".

export type NumbersState =
  | { readonly status: 'idle' }
  | { readonly status: 'saved' }
  | {
      readonly status: 'error';
      readonly code: 'invalid' | 'numbers_exist' | 'same_prefix';
    };

const BACK = '/settings/numbers';

function kindOf(value: FormDataEntryValue | null): '380' | '381' | undefined {
  return value === '380' || value === '381' ? value : undefined;
}
function yearOf(value: FormDataEntryValue | null): number | undefined {
  const year = typeof value === 'string' && /^\d{4}$/.test(value) ? Number(value) : NaN;
  return year >= 2000 && year <= 9999 ? year : undefined;
}

/** The prefix of a range, from a year on (never for a year that has numbers). */
export async function savePrefixAction(
  _previous: NumbersState,
  formData: FormData,
): Promise<NumbersState> {
  const member = await memberOrRedirect('masterData.write', BACK);
  const kind = kindOf(formData.get('kind'));
  const year = yearOf(formData.get('fromYear'));
  const raw = formData.get('prefix');
  const prefix = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!kind || !year || !/^[A-Z0-9]{1,8}$/.test(prefix))
    return { status: 'error', code: 'invalid' };
  const result = await inTenant(member, (tx) => setRangePrefix(tx, kind, year, prefix));
  if (result !== 'ok') return { status: 'error', code: result };
  revalidatePath(BACK);
  return { status: 'saved' };
}

/** The number a range starts at in a year, for businesses that continue their Word numbering. */
export async function saveStartAction(
  _previous: NumbersState,
  formData: FormData,
): Promise<NumbersState> {
  const member = await memberOrRedirect('masterData.write', BACK);
  const kind = kindOf(formData.get('kind'));
  const year = yearOf(formData.get('year'));
  const raw = formData.get('first');
  const first = typeof raw === 'string' && /^\d{1,8}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!kind || !year || !(first >= 1)) return { status: 'error', code: 'invalid' };
  const result = await inTenant(member, (tx) => setRangeStart(tx, kind, year, first));
  if (result !== 'ok') return { status: 'error', code: result };
  revalidatePath(BACK);
  return { status: 'saved' };
}

/** "Nummernkreise passen so": the owner looked at them and changes nothing. Ticks the checklist of the dashboard. */
export async function confirmNumbersAction(): Promise<void> {
  const member = await memberOrRedirect('masterData.write', BACK);
  await inTenant(member, (tx) => markOnboarding(tx, 'numbers_confirmed'));
  revalidatePath(BACK);
}
