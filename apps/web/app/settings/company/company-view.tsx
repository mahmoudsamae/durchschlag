import { Card, Table, TableCell, TableHeaderCell } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';

import type { Notice } from '../../../lib/auth/guard';
import type { CompanyValues } from '../../../lib/settings/company-form';
import styles from '../../account.module.css';
import { PageFrame, PageHeader } from '../../components/page-header';
import { CompanyForm } from './company-form';

// The company master data page (ADR-0016) as one view: the page fills it from the database, /styleguide/pages
// from fixtures.

export interface CompanyViewProps {
  readonly notice: Notice | null;
  readonly stored: boolean;
  readonly initial: CompanyValues;
  readonly editable: boolean;
  readonly audit: ReadonlyArray<{
    readonly at: Date | number;
    readonly field: string;
    readonly oldMasked: string | null;
    readonly newMasked: string | null;
  }>;
  readonly locale: string;
}

export function CompanyView({
  notice,
  stored,
  initial,
  editable,
  audit,
  locale,
}: CompanyViewProps) {
  const t = useTranslations('settings.company');
  const notices = useTranslations('settings.notices');
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <PageFrame width="form">
      <PageHeader kicker={t('kicker')} title={t('title')} intro={t('intro')} />
      {notice ? (
        <p
          className={styles['notice']}
          role="status"
          data-tone={notice === 'saved' ? 'ok' : 'warn'}
        >
          {notices(notice)}
        </p>
      ) : null}
      {stored ? null : <p className={styles['muted']}>{t('empty')}</p>}
      <CompanyForm initial={initial} editable={editable} />
      {editable ? (
        <Card title={t('audit.title')}>
          {audit.length === 0 ? (
            <p className={styles['muted']}>{t('audit.none')}</p>
          ) : (
            <Table aria-label={t('audit.title')}>
              <thead>
                <tr>
                  <TableHeaderCell>{t('audit.at')}</TableHeaderCell>
                  <TableHeaderCell>{t('audit.field')}</TableHeaderCell>
                  <TableHeaderCell>{t('audit.from')}</TableHeaderCell>
                  <TableHeaderCell>{t('audit.to')}</TableHeaderCell>
                </tr>
              </thead>
              <tbody>
                {audit.map((entry, index) => (
                  <tr key={index}>
                    <TableCell>{when.format(entry.at)}</TableCell>
                    <TableCell>{entry.field.toUpperCase()}</TableCell>
                    <TableCell className={styles['mono']}>{entry.oldMasked ?? '–'}</TableCell>
                    <TableCell className={styles['mono']}>{entry.newMasked ?? '–'}</TableCell>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      ) : null}
    </PageFrame>
  );
}
