'use client';

import type { IncomingStatus, IncomingVerdict } from '@durchschlag/core';
import { Button, Checkbox, Dialog, DialogContent, Icon } from '@durchschlag/ui';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState, useTransition } from 'react';

import styles from '../incoming.module.css';
import {
  incomingDownloadUrlAction,
  incomingStatusAction,
  recheckIncomingAction,
  viewedIncomingAction,
} from '../actions';

/** Records the view once the page is really open. Renders nothing. */
export function RecordViewed({ id }: { id: string }) {
  useEffect(() => {
    void viewedIncomingAction(id);
  }, [id]);
  return null;
}

/** Asks the server again while a validation is under way. */
export function AwaitVerdict({ verdict }: { verdict: IncomingVerdict }) {
  const router = useRouter();
  useEffect(() => {
    if (verdict !== 'pending') return;
    const timer = setInterval(() => {
      router.refresh();
    }, 2000);
    return () => {
      clearInterval(timer);
    };
  }, [verdict, router]);
  return null;
}

export function IncomingActions({
  id,
  status,
  verdict,
  bankToConfirm,
  hasReport,
  isPdf,
  canWrite,
  canExport,
}: {
  id: string;
  status: IncomingStatus;
  verdict: IncomingVerdict;
  /** A bank warning that nobody has confirmed yet. */
  bankToConfirm: boolean;
  hasReport: boolean;
  isPdf: boolean;
  canWrite: boolean;
  canExport: boolean;
}) {
  const t = useTranslations('incoming.actions');
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [failed, setFailed] = useState(false);

  const run = (action: () => Promise<{ status: string }>) => {
    setFailed(false);
    startTransition(async () => {
      const result = await action().catch(() => ({ status: 'failed' }));
      if (result.status !== 'ok') setFailed(true);
      router.refresh();
    });
  };

  const download = (kind: 'original' | 'xml' | 'report') => {
    run(async () => {
      const result = await incomingDownloadUrlAction(id, kind);
      if (result.url) window.location.assign(result.url);
      return result;
    });
  };

  return (
    <div className={styles['actions']}>
      {canWrite && status === 'received' ? (
        <Button
          disabled={busy}
          icon={<Icon name="check" size="sm" />}
          onClick={() => {
            if (bankToConfirm) setOpen(true);
            else run(() => incomingStatusAction(id, 'check', false));
          }}
        >
          {t('check')}
        </Button>
      ) : null}
      {canWrite && status === 'checked' ? (
        <Button
          disabled={busy}
          onClick={() => {
            run(() => incomingStatusAction(id, 'pay', false));
          }}
        >
          {t('pay')}
        </Button>
      ) : null}
      {canWrite && status === 'paid' ? (
        <Button
          variant="quiet"
          disabled={busy}
          onClick={() => {
            run(() => incomingStatusAction(id, 'revert_payment', false));
          }}
        >
          {t('revertPayment')}
        </Button>
      ) : null}
      {canWrite && verdict !== 'pending' ? (
        <Button
          variant="quiet"
          disabled={busy}
          icon={<Icon name="replay" size="sm" />}
          onClick={() => {
            run(() => recheckIncomingAction(id));
          }}
        >
          {t('recheck')}
        </Button>
      ) : null}
      {canExport ? (
        <>
          <Button
            variant="secondary"
            disabled={busy}
            icon={<Icon name="download" size="sm" />}
            onClick={() => {
              download('original');
            }}
          >
            {isPdf ? t('originalPdf') : t('originalXml')}
          </Button>
          {isPdf ? (
            <Button
              variant="secondary"
              disabled={busy}
              icon={<Icon name="download" size="sm" />}
              onClick={() => {
                download('xml');
              }}
            >
              {t('xml')}
            </Button>
          ) : null}
          {hasReport ? (
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => {
                download('report');
              }}
            >
              {t('report')}
            </Button>
          ) : null}
        </>
      ) : null}
      {failed ? (
        <p className={styles['notice']} data-tone="problem" role="status">
          {t('failed')}
        </p>
      ) : null}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={t('confirmTitle')}
          description={t('confirmText')}
          closeLabel={t('cancel')}
          actions={
            <Button
              onClick={() => {
                setOpen(false);
                run(() => incomingStatusAction(id, 'check', confirmed));
              }}
            >
              {t('check')}
            </Button>
          }
        >
          <Checkbox
            label={t('bankConfirmed')}
            checked={confirmed}
            onChange={(e) => {
              setConfirmed(e.target.checked);
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
