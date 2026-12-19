'use client';

import { Button } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { downloadExportAction, requestExportAction } from './actions';
import styles from './list.module.css';

export function ExportPanel({
  ids,
  from,
  to,
  exports,
}: {
  readonly ids: readonly string[];
  readonly from: string;
  readonly to: string;
  readonly exports: ReadonlyArray<{
    readonly id: string;
    readonly kind: 'gobd' | 'csv';
    readonly status: 'queued' | 'running' | 'ready' | 'failed';
    readonly invoiceCount: number;
  }>;
}) {
  const t = useTranslations('invoices');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selected = (): string[] => {
    const boxes = document.querySelectorAll<HTMLInputElement>('input[name="selected"]:checked');
    return [...boxes].map((b) => b.value).filter((id) => ids.includes(id));
  };

  const run = async (kind: 'gobd' | 'csv', mode: 'range' | 'selection') => {
    setBusy(true);
    setMessage(null);
    const result = await requestExportAction({
      kind,
      ...(mode === 'range' ? { from, to } : { ids: selected() }),
    });
    setBusy(false);
    if (result.status === 'ok') setMessage(t('exportQueued'));
    else if (result.status === 'empty') setMessage(t('exportEmpty'));
    else if (result.status === 'too_large') setMessage(t('exportTooLarge'));
    else setMessage(t('exportFailed'));
  };

  const download = async (id: string) => {
    const result = await downloadExportAction(id);
    if (result.status === 'ok') window.location.assign(result.url);
    else setMessage(t('exportFailed'));
  };

  return (
    <section className={styles['exports']} aria-labelledby="export-heading">
      <h2 id="export-heading">{t('exportTitle')}</h2>
      <p>{t('exportHint')}</p>
      <p>{t('csvLabel')}</p>
      <form id="export-form" className={styles['toolbar']}>
        <Button
          type="button"
          disabled={busy || !from || !to}
          onClick={() => void run('gobd', 'range')}
        >
          {t('exportGobdRange')}
        </Button>
        <Button
          type="button"
          disabled={busy || !from || !to}
          onClick={() => void run('csv', 'range')}
        >
          {t('exportCsvRange')}
        </Button>
        <Button type="button" disabled={busy} onClick={() => void run('gobd', 'selection')}>
          {t('exportGobdSelection')}
        </Button>
        <Button type="button" disabled={busy} onClick={() => void run('csv', 'selection')}>
          {t('exportCsvSelection')}
        </Button>
      </form>
      {message ? <p role="status">{message}</p> : null}
      {exports.length > 0 ? (
        <ul>
          {exports.map((item) => (
            <li key={item.id}>
              {t(`exportKind.${item.kind}`)} · {t(`exportStatus.${item.status}`)} ·{' '}
              {t('exportCount', { count: item.invoiceCount })}
              {item.status === 'ready' ? (
                <>
                  {' '}
                  <button type="button" onClick={() => void download(item.id)}>
                    {t('exportDownload')}
                  </button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
