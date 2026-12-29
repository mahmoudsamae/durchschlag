'use client';

import type { InvoiceState } from '@durchschlag/core';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTrigger,
  Field,
  Icon,
  TextInput,
} from '@durchschlag/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import styles from './invoice.module.css';
import {
  downloadUrlAction,
  finalizeAction,
  markSentAction,
  reissueAction,
  reopenReviewAction,
  retryArtifactsAction,
  retryValidationAction,
  stornoAction,
} from './actions';

// The buttons of the invoice page, by state and role (ADR-0017). The page decides what is offered; every action checks
// the session and the role again on the server, and the database checks them a third time. Nothing here is a lock.

export interface InvoiceActionsProps {
  readonly id: string;
  readonly status: InvoiceState;
  readonly documentType: '380' | '381';
  readonly failedOrigin: 'extracting' | 'reviewed' | null;
  readonly artifactsStatus: 'pending' | 'ready' | 'failed' | null;
  /** XRechnung is produced next to the ZUGFeRD PDF. */
  readonly withXrechnung: boolean;
  readonly canWrite: boolean;
  readonly canExport: boolean;
  /** The number the next finalization would take (a preview, not a reservation). */
  readonly nextNumber: string | null;
  readonly artifacts: readonly { readonly id: string; readonly kind: 'xml' | 'pdf' }[];
  readonly hasCorrection: boolean;
  readonly hasReissue: boolean;
}

/** While files are being made or the validation runs, the page looks again every two seconds. */
export function AutoRefresh({ active }: { readonly active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      router.refresh();
    }, 2000);
    return () => {
      clearInterval(timer);
    };
  }, [active, router]);
  return null;
}

export function InvoiceActions(props: InvoiceActionsProps) {
  const t = useTranslations('invoice');
  const router = useRouter();
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<string>();
  const { id, status, canWrite, canExport } = props;

  /** One action at a time; the result is a message or a page refresh. */
  const run = async (name: string, work: () => Promise<string | undefined>): Promise<void> => {
    setBusy(name);
    setMessage(undefined);
    try {
      const outcome = await work();
      if (outcome) setMessage(outcome);
      else router.refresh();
    } catch {
      setMessage(t('errors.generic'));
    } finally {
      setBusy(undefined);
    }
  };

  /** The click handler of a button: runs the work, one action at a time. */
  const act = (name: string, work: () => Promise<string | undefined>) => () => {
    void run(name, work);
  };

  const download = (artifactId: string): Promise<void> =>
    run(`download-${artifactId}`, async () => {
      const result = await downloadUrlAction(artifactId);
      if (result.status !== 'ok') return t('errors.forbidden');
      window.location.assign(result.url);
      return undefined;
    });

  const canFinalize = canWrite && status === 'validated';
  const canStorno =
    canWrite &&
    props.documentType === '380' &&
    (status === 'finalized' || status === 'sent') &&
    !props.hasCorrection;
  const canReissue =
    canWrite && status === 'cancelled' && props.documentType === '380' && !props.hasReissue;

  return (
    <div className={styles['actions']} data-tour="files">
      {status === 'in_review' && canWrite ? (
        <Link className={styles['primaryLink']} href={`/invoices/${id}/review`}>
          <Icon name="check" size="sm" /> {t('actions.continueReview')}
        </Link>
      ) : null}

      {status === 'validation_failed' && canWrite ? (
        <Button
          loading={busy === 'reopen'}
          onClick={act('reopen', async () => {
            const r = await reopenReviewAction(id);
            if (r.status === 'forbidden') return t('errors.forbidden');
            router.push(`/invoices/${id}/review`);
            return undefined;
          })}
        >
          {t('actions.fix')}
        </Button>
      ) : null}

      {status === 'failed' && props.failedOrigin === 'reviewed' && canWrite ? (
        <Button
          loading={busy === 'retryValidation'}
          onClick={act('retryValidation', async () => {
            const r = await retryValidationAction(id);
            return r.status === 'forbidden' ? t('errors.forbidden') : undefined;
          })}
        >
          {t('actions.retryValidation')}
        </Button>
      ) : null}

      {canFinalize ? (
        <FinalizeDialog
          {...props}
          onDone={() => {
            router.refresh();
          }}
        />
      ) : null}

      {props.artifactsStatus === 'failed' && canWrite ? (
        <Button
          variant="secondary"
          loading={busy === 'retryArtifacts'}
          onClick={act('retryArtifacts', async () => {
            const r = await retryArtifactsAction(id);
            return r.status === 'forbidden' ? t('errors.forbidden') : undefined;
          })}
        >
          {t('actions.retryArtifacts')}
        </Button>
      ) : null}

      {canExport
        ? props.artifacts.map((a) => (
            <Button
              key={a.id}
              variant="secondary"
              icon={<Icon name="document" size="sm" />}
              loading={busy === `download-${a.id}`}
              onClick={() => {
                void download(a.id);
              }}
            >
              {t(`actions.download.${a.kind}`)}
            </Button>
          ))
        : null}

      {status === 'finalized' && canWrite ? (
        <Button
          variant="secondary"
          loading={busy === 'sent'}
          onClick={act('sent', async () => {
            const r = await markSentAction(id);
            return r.status === 'forbidden' ? t('errors.forbidden') : undefined;
          })}
        >
          {t('actions.markSent')}
        </Button>
      ) : null}

      {canStorno ? (
        <StornoDialog
          id={id}
          onDone={(to) => {
            router.push(`/invoices/${to}/review`);
          }}
        />
      ) : null}

      {canReissue ? (
        <Button
          loading={busy === 'reissue'}
          onClick={act('reissue', async () => {
            const r = await reissueAction(id);
            if (r.status !== 'ok') return t('errors.generic');
            router.push(`/invoices/${r.id}/review`);
            return undefined;
          })}
        >
          {t('actions.reissue')}
        </Button>
      ) : null}

      {message ? (
        <p className={styles['message']} role="alert">
          {message}
        </p>
      ) : null}
    </div>
  );
}

/** "Festschreiben": a confirm dialog that says it cannot be undone and shows the number that will be taken. */
function FinalizeDialog({
  id,
  nextNumber,
  documentType,
  withXrechnung,
  onDone,
}: InvoiceActionsProps & { readonly onDone: () => void }) {
  const t = useTranslations('invoice');
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [limited, setLimited] = useState(false);

  const confirm = async (): Promise<void> => {
    if (pending) return; // a double click does nothing: the button is also disabled, and the server is idempotent
    setPending(true);
    setError(undefined);
    setLimited(false);
    try {
      const r = await finalizeAction(id);
      if (r.status === 'finalized' || r.status === 'already') {
        setOpen(false);
        onDone();
      } else if (r.status === 'refused') {
        setError(t(`finalize.refused.${r.code}`));
      } else if (r.status === 'limit') {
        setLimited(!r.demo);
        setError(
          t(
            r.demo
              ? 'finalize.limitDemo'
              : r.canUpgrade
                ? 'finalize.limitUpgrade'
                : 'finalize.limitTop',
            { limit: r.limit },
          ),
        );
      } else if (r.status === 'not_validated') {
        setError(t('finalize.notValidated'));
      } else {
        setError(t('errors.forbidden'));
      }
    } catch {
      setError(t('errors.generic'));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button icon={<Icon name="check" size="sm" />}>{t('actions.finalize')}</Button>
      </DialogTrigger>
      <DialogContent
        title={t(documentType === '381' ? 'finalize.titleCorrection' : 'finalize.title')}
        description={t('finalize.irreversible')}
        closeLabel={t('close')}
        actions={
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={pending}>
                {t('cancel')}
              </Button>
            </DialogClose>
            <Button loading={pending} disabled={pending} onClick={() => void confirm()}>
              {t('finalize.confirm')}
            </Button>
          </>
        }
      >
        <ul className={styles['consequences']}>
          <li>{t('finalize.consequenceNumber')}</li>
          <li>{t('finalize.consequenceFrozen')}</li>
          <li>
            {t(withXrechnung ? 'finalize.consequenceFilesBoth' : 'finalize.consequenceFilesPdf')}
          </li>
          {documentType === '381' ? <li>{t('finalize.consequenceCancels')}</li> : null}
        </ul>
        {nextNumber ? (
          <p className={styles['nextNumber']} data-testid="next-number">
            {t('finalize.nextNumber')} <strong>{nextNumber}</strong>
          </p>
        ) : null}
        {error ? (
          <p className={styles['message']} role="alert">
            {error} {limited ? <Link href="/settings/billing">{t('finalize.toPlans')}</Link> : null}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** "Stornieren": a reason is required; the result is a correction draft that goes through review like any invoice. */
function StornoDialog({
  id,
  onDone,
}: {
  readonly id: string;
  readonly onDone: (id: string) => void;
}) {
  const t = useTranslations('invoice');
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const valid = reason.trim().length > 0 && reason.trim().length <= 500;

  const create = async (): Promise<void> => {
    if (!valid || pending) return;
    setPending(true);
    setError(undefined);
    try {
      const r = await stornoAction(id, reason);
      if (r.status === 'ok') {
        setOpen(false);
        onDone(r.id);
      } else {
        setError(r.status === 'invalid' ? t('storno.invalid') : t('errors.forbidden'));
      }
    } catch {
      setError(t('errors.generic'));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary">{t('actions.storno')}</Button>
      </DialogTrigger>
      <DialogContent
        title={t('storno.title')}
        description={t('storno.explain')}
        closeLabel={t('close')}
        actions={
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={pending}>
                {t('cancel')}
              </Button>
            </DialogClose>
            <Button loading={pending} disabled={!valid || pending} onClick={() => void create()}>
              {t('storno.create')}
            </Button>
          </>
        }
      >
        <Field label={t('storno.reason')} help={t('storno.reasonHelp')} required>
          <TextInput
            value={reason}
            maxLength={500}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        </Field>
        {error ? (
          <p className={styles['message']} role="alert">
            {error}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
