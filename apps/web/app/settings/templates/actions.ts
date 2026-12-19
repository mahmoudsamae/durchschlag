'use server';

import { deleteTemplate } from '@durchschlag/db';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { inTenant } from '../../../lib/auth/context';
import { memberOrRedirect } from '../../../lib/auth/guard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function deleteTemplateAction(formData: FormData): Promise<void> {
  const member = await memberOrRedirect('invoice.write', '/settings/templates');
  const id = formData.get('id');
  if (typeof id !== 'string' || !UUID.test(id)) return;
  const gone = await inTenant(member, (tx) => deleteTemplate(tx, id));
  if (!gone) redirect('/settings/templates?notice=not-found');
  revalidatePath('/settings/templates');
}
