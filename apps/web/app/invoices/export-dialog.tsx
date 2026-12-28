'use client';

import {
  Button,
  DateInput,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  Icon,
  Select,
} from '@durchschlag/ui';
import type { DateLocale } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { DEMO_NUMBERS } from '../../lib/demo/limits';
import { downloadExportAction, requestExportAction } from './actions';
import type { ListExport } from './list-types';
import styles from './list.module.css';

type Scope = 'range' | 'selection';
type Kind = 'gobd' | 'csv';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// The one export entry point of the list (ADR-0011: one primary action per view). The dialog asks what to
// export (a date range or the selected rows) and in which format, and keeps the honest CSV label next to the choice.

function ExportBody({
  scope: initialScope,
  from: initialFrom,
  to: initialTo,
  selectedIds,
  exports,
  locale,
}: {
  scope: Scope;
  from: string;
  to: string;
  selectedIds: readonly string[];
  exports: readonly ListExport[];
  locale: DateLocale;
}) {
  const t = useTranslations('invoices');
  const router = useRouter();
  const [scope, setScope] = useState<Scope>(initialScope);
  const [kind, setKind] = useState<Kind>('gobd');
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const rangeReady = ISO_DATE.test(from) && ISO_DATE.test(to);
  const ready = scope === 'range' ? rangeReady : selectedIds.length > 0;

  const run = async () => {
    setBusy(true);
    setMessage(null);
    const result = await requestExportAction({
      kind,
      ...(scope === 'range' ? { from, to } : { ids: [...selectedIds] }),
    });
    setBusy(false);
    if (result.status === 'ok') {
      setMessage(t('exportQueued'));
      router.refresh();
    } else if (result.status === 'empty') setMessage(t('exportEmpty'));
    else if (result.status === 'too_large') setMessage(t('exportTooLarge'));
    else if (result.status === 'demo_limit') setMessage(t('exportDemoLimit', DEMO_NUMBERS));
    else setMessage(t('exportFailed'));
  };

  const download = async (id: string) => {
    const result = await downloadExportAction(id);
    if (result.status === 'ok') window.location.assign(result.url);
    else setMessage(t('exportFailed'));
  };

  return (
    <div className={styles['exportBody']}>
      <p className={styles['hint']}>{t('exportHint')}</p>
      <Field label={t('exportScope')}>
        <Select
          value={scope}
          onChange={(e) => {
            setScope(e.target.value === 'selection' ? 'selection' : 'range');
          }}
        >
          <option value="range">{t('exportScopeRange')}</option>
          <option value="selection">
            {t('exportScopeSelection', { count: selectedIds.length })}
          </option>
        </Select>
      </Field>
      {scope === 'range' ? (
        <div className={styles['exportDates']}>
          <Field label={t('from')}>
            <DateInput
              locale={locale}
              value={from}
              placeholder={t('datePlaceholder')}
              onValueChange={(iso, text) => {
                setFrom(iso ?? text);
              }}
            />
          </Field>
          <Field label={t('to')}>
            <DateInput
              locale={locale}
              value={to}
              placeholder={t('datePlaceholder')}
              onValueChange={(iso, text) => {
                setTo(iso ?? text);
              }}
            />
          </Field>
        </div>
      ) : null}
      <Field label={t('exportFormat')} help={kind === 'csv' ? t('csvLabel') : t('gobdLabel')}>
        <Select
          value={kind}
          onChange={(e) => {
            setKind(e.target.value === 'csv' ? 'csv' : 'gobd');
          }}
        >
          <option value="gobd">{t('exportKind.gobd')}</option>
          <option value="csv">{t('exportKind.csv')}</option>
        </Select>
      </Field>
      {!ready ? (
        <p className={styles['hint']}>
          {scope === 'range' ? t('exportRangeNeeded') : t('exportSelectionNeeded')}
        </p>
      ) : null}
      <div className={styles['exportActions']}>
        <Button
          loading={busy}
          aria-disabled={!ready || busy ? true : undefined}
          onClick={() => {
            if (ready) void run();
          }}
        >
          {t('exportRun')}
        </Button>
        <DialogClose asChild>
          <Button variant="quiet">{t('cancel')}</Button>
        </DialogClose>
      </div>
      {message ? (
        <p role="status" className={styles['hint']}>
          {message}
        </p>
      ) : null}
      {exports.length > 0 ? (
        <section aria-labelledby="recent-exports" className={styles['recent']}>
          <h3 id="recent-exports" className={styles['recentTitle']}>
            {t('exportRecent')}
          </h3>
          <ul className={styles['recentList']}>
            {exports.map((item) => (
              <li key={item.id}>
                <span>
                  {t(`exportKind.${item.kind}`)} · {t(`exportStatus.${item.status}`)} ·{' '}
                  {t('exportCount', { count: item.invoiceCount })}
                </span>
                {item.status === 'ready' ? (
                  <Button
                    variant="quiet"
                    size="sm"
                    icon={<Icon name="download" size="sm" />}
                    onClick={() => void download(item.id)}
                  >
                    {t('exportDownload')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function ExportDialog({
  open,
  onOpenChange,
  scope,
  from,
  to,
  selectedIds,
  exports,
  locale,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: Scope;
  from: string;
  to: string;
  selectedIds: readonly string[];
  exports: readonly ListExport[];
  locale: DateLocale;
}) {
  const t = useTranslations('invoices');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('exportTitle')}
        description={t('exportIntro')}
        closeLabel={t('close')}
      >
        <ExportBody
          scope={scope}
          from={from}
          to={to}
          selectedIds={selectedIds}
          exports={exports}
          locale={locale}
        />
      </DialogContent>
    </Dialog>
  );
}
