import { can } from '@durchschlag/core';
import { listTemplates } from '@durchschlag/db';
import { Button, Card } from '@durchschlag/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import { deleteTemplateAction } from './actions';
import { PageFrame, PageHeader } from '../../components/page-header';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.templates');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

export default async function TemplatesPage() {
  const t = await getTranslations('settings.templates');
  const locale = await getLocale();
  const member = await requireMember('masterData.read');
  const editable = can(member.role, 'invoice.write');
  const templates = await inTenant(member, (tx) => listTemplates(tx));
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <PageFrame width="form">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      <Card title={t('list')}>
        {templates.length === 0 ? (
          <p>{t('none')}</p>
        ) : (
          <ul>
            {templates.map((item) => (
              <li key={item.id}>
                <p>
                  {t('fingerprint')}: <code>{item.fingerprint.slice(0, 12)}</code>
                </p>
                <p>
                  {t('engine')}: {item.engineVersion}
                </p>
                <p>
                  {t('updated')}: {item.updatedAt ? when.format(item.updatedAt) : '—'}
                </p>
                {editable ? (
                  <form action={deleteTemplateAction}>
                    <input type="hidden" name="id" value={item.id} />
                    <Button type="submit" variant="danger">
                      {t('delete')}
                    </Button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageFrame>
  );
}
