'use client';

import {
  DEMO_LIMITS,
  INTAKE_LIMITS,
  isIntakeErrorCode,
  type IntakeErrorCode,
} from '@durchschlag/core';
import { Button, Card, Icon } from '@durchschlag/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';

import { DEMO_NUMBERS, isDemoUploadCode, type DemoUploadCode } from '../../../lib/demo/limits';
import styles from './upload.module.css';

// Upload screen (ADR-0013): drop zone and file button, a quick check in the browser (the server decides), upload
// progress, then the pipeline steps by polling until the invoice is ready for review. Every rejection code has its
// own plain message (messages: upload.errors).

const STEPS = ['uploaded', 'checked', 'converted', 'ready'] as const;
type Step = (typeof STEPS)[number];
type Failure = IntakeErrorCode | DemoUploadCode | 'network' | 'internal' | 'timeout';

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'uploading'; readonly name: string; readonly progress: number }
  | {
      readonly kind: 'tracking';
      readonly name: string;
      readonly documentId: string;
      readonly duplicate: boolean;
      readonly reached: Step;
      readonly invoiceId?: string;
      readonly uploadedAt?: string;
      readonly duplicateInvoiceId?: string;
    }
  | { readonly kind: 'failed'; readonly name?: string; readonly at: Step; readonly code: Failure };

const POLL_MS = 1000;
const POLL_LIMIT_MS = 120_000;

/** The browser's quick check: size and the first bytes (PDF or ZIP). The server checks everything again. */
async function precheck(file: File, demo: boolean): Promise<Failure | null> {
  if (file.size === 0) return 'file_empty';
  if (demo && file.size > DEMO_LIMITS.uploadMaxBytes) return 'demo_too_large';
  if (file.size > INTAKE_LIMITS.maxUploadBytes) return 'file_too_large';
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  const pdf = [0x25, 0x50, 0x44, 0x46, 0x2d].every((b, i) => head[i] === b);
  const zip = [0x50, 0x4b, 0x03, 0x04].every((b, i) => head[i] === b);
  return pdf || zip ? null : 'type_not_allowed';
}

interface Accepted {
  readonly documentId: string;
  readonly duplicate: boolean;
  readonly uploadedAt?: string;
  readonly invoiceId?: string;
}

/** XMLHttpRequest, because fetch cannot report upload progress. */
function send(
  file: File,
  url: string,
  onProgress: (share: number) => void,
): Promise<Accepted | Failure> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onerror = () => {
      resolve('network');
    };
    xhr.onload = () => {
      let body: unknown;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        resolve('internal');
        return;
      }
      const data = body as {
        documentId?: unknown;
        duplicate?: unknown;
        error?: unknown;
        uploadedAt?: unknown;
        invoiceId?: unknown;
      };
      if (xhr.status === 202 && typeof data.documentId === 'string') {
        resolve({
          documentId: data.documentId,
          duplicate: data.duplicate === true,
          ...(typeof data.uploadedAt === 'string' ? { uploadedAt: data.uploadedAt } : {}),
          ...(typeof data.invoiceId === 'string' ? { invoiceId: data.invoiceId } : {}),
        });
      } else {
        resolve(
          isIntakeErrorCode(data.error) || isDemoUploadCode(data.error) ? data.error : 'internal',
        );
      }
    };
    xhr.send(file);
  });
}

/** Where the screen talks to (ADR-0017). */
export interface UploadEndpoints {
  readonly upload: string;
  /** Status of a document is `${status}/${documentId}`. */
  readonly status: string;
  /** The page of the invoice once it is ready for review: `${reviewBefore}<invoice id>${reviewAfter}`. Strings, because a server page passes them. */
  readonly reviewBefore: string;
  readonly reviewAfter: string;
}

export function UploadScreen({
  endpoints,
  demo = false,
}: {
  readonly endpoints: UploadEndpoints;
  /** The visitor works with invented data: the page says so. Never for a real company. */
  readonly demo?: boolean;
}) {
  const t = useTranslations('upload');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const start = useCallback(
    async (file: File) => {
      const early = await precheck(file, demo);
      if (early) {
        setPhase({ kind: 'failed', name: file.name, at: 'checked', code: early });
        return;
      }
      setPhase({ kind: 'uploading', name: file.name, progress: 0 });
      const result = await send(file, endpoints.upload, (progress) => {
        setPhase({ kind: 'uploading', name: file.name, progress });
      });
      if (typeof result === 'string') {
        const at: Step = result === 'network' || result === 'internal' ? 'uploaded' : 'checked';
        setPhase({ kind: 'failed', name: file.name, at, code: result });
        return;
      }
      setPhase({
        kind: 'tracking',
        name: file.name,
        documentId: result.documentId,
        duplicate: result.duplicate,
        reached: 'checked',
        ...(result.uploadedAt ? { uploadedAt: result.uploadedAt } : {}),
        ...(result.invoiceId ? { duplicateInvoiceId: result.invoiceId } : {}),
      });
    },
    [endpoints.upload, demo],
  );

  // Polls the intake status while a document is on its way.
  const tracking = phase.kind === 'tracking' && phase.reached !== 'ready' ? phase : null;
  const documentId = tracking?.documentId;
  useEffect(() => {
    if (!documentId) return;
    const started = Date.now();
    let stopped = false;
    const timer = setInterval(() => {
      if (Date.now() - started > POLL_LIMIT_MS) {
        stopped = true;
        clearInterval(timer);
        setPhase((p) => ({
          kind: 'failed',
          name: p.kind === 'tracking' ? p.name : '',
          at: 'converted',
          code: 'timeout',
        }));
        return;
      }
      void fetch(`${endpoints.status}/${documentId}`, { cache: 'no-store' })
        .then((r) =>
          r.ok
            ? (r.json() as Promise<{ stage?: string; invoiceId?: string; error?: string }>)
            : null,
        )
        .then((view) => {
          if (stopped || !view) return;
          if (view.stage === 'failed') {
            stopped = true;
            clearInterval(timer);
            setPhase((p) => ({
              kind: 'failed',
              name: p.kind === 'tracking' ? p.name : '',
              at: 'converted',
              code: isIntakeErrorCode(view.error) ? view.error : 'convert_failed',
            }));
            return;
          }
          const reached = STEPS.find((s) => s === view.stage);
          if (!reached) return;
          if (reached === 'ready') {
            stopped = true;
            clearInterval(timer);
          }
          setPhase((p) =>
            p.kind === 'tracking'
              ? { ...p, reached, ...(view.invoiceId ? { invoiceId: view.invoiceId } : {}) }
              : p,
          );
        })
        .catch(() => undefined); // a missed poll is retried on the next tick
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [documentId, endpoints.status]);

  const pick = (files: FileList | null) => {
    const file = files?.[0];
    if (file) void start(file);
  };
  const busy =
    phase.kind === 'uploading' || (phase.kind === 'tracking' && phase.reached !== 'ready');

  return (
    <div className={styles['page']}>
      <header className={styles['masthead']}>
        <p className={styles['kicker']}>{demo ? t('kickerDemo') : t('kicker')}</p>
        <h1 className={styles['title']}>{t('title')}</h1>
        <p className={styles['intro']}>{t('intro')}</p>
      </header>

      <Card className={styles['card']}>
        <div
          className={styles['drop']}
          data-dragging={dragging || undefined}
          data-busy={busy || undefined}
          onDragOver={(event) => {
            event.preventDefault();
            if (!busy) setDragging(true);
          }}
          onDragLeave={() => {
            setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (!busy) pick(event.dataTransfer.files);
          }}
        >
          <Icon name="document" size="lg" weight="thin" />
          <p className={styles['dropTitle']}>{t('dropzone')}</p>
          <p className={styles['allowed']}>
            {demo ? t('allowedDemo', DEMO_NUMBERS) : t('allowed')}
          </p>
          <input
            ref={input}
            id="upload-file"
            type="file"
            className={styles['file']}
            accept=".pdf,.docx,.xlsx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={busy}
            onChange={(event) => {
              pick(event.currentTarget.files);
              event.currentTarget.value = '';
            }}
          />
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              input.current?.click();
            }}
          >
            {t('choose')}
          </Button>
          <p className={styles['note']}>{t('fictitious')}</p>
        </div>

        {phase.kind !== 'idle' && <Progress phase={phase} endpoints={endpoints} />}
      </Card>
    </div>
  );
}

function stepState(phase: Phase, step: Step): 'done' | 'active' | 'pending' | 'failed' {
  const index = STEPS.indexOf(step);
  switch (phase.kind) {
    case 'idle':
      return 'pending';
    case 'uploading':
      return index === 0 ? 'active' : 'pending';
    case 'tracking': {
      const reached = STEPS.indexOf(phase.reached);
      if (index <= reached) return 'done';
      return index === reached + 1 ? 'active' : 'pending';
    }
    case 'failed': {
      const at = STEPS.indexOf(phase.at);
      if (index < at) return 'done';
      return index === at ? 'failed' : 'pending';
    }
  }
}

function Progress({
  phase,
  endpoints,
}: {
  readonly phase: Exclude<Phase, { kind: 'idle' }>;
  readonly endpoints: UploadEndpoints;
}) {
  const t = useTranslations('upload');
  const name = phase.name ?? '';
  return (
    <section className={styles['progress']} aria-labelledby="upload-progress">
      <h2 id="upload-progress" className={styles['progressTitle']}>
        {name === '' ? t('stepsLabel') : t('stepsFor', { name })}
      </h2>
      <ol className={styles['steps']}>
        {STEPS.map((step) => {
          const state = stepState(phase, step);
          return (
            <li key={step} className={styles['step']} data-state={state}>
              <span className={styles['marker']} aria-hidden="true">
                {state === 'done' ? (
                  <Icon name="check" size="sm" />
                ) : state === 'failed' ? (
                  <Icon name="close" size="sm" />
                ) : null}
              </span>
              <span className={styles['stepLabel']}>{t(`steps.${step}`)}</span>
              <span className={styles['srOnly']}>{t(`stepState.${state}`)}</span>
            </li>
          );
        })}
      </ol>

      <div role="status" aria-live="polite" className={styles['status']}>
        {phase.kind === 'uploading' && (
          <>
            <progress className={styles['bar']} max={1} value={phase.progress} />
            <span>{t('percent', { percent: Math.round(phase.progress * 100) })}</span>
          </>
        )}
        {phase.kind === 'tracking' && phase.duplicate && (
          <p>
            {phase.uploadedAt && phase.duplicateInvoiceId ? (
              <>
                {t('duplicateOn', {
                  date: new Date(phase.uploadedAt).toLocaleString(),
                })}{' '}
                <Link href={`/invoices/${phase.duplicateInvoiceId}`}>{t('duplicateOpen')}</Link>
              </>
            ) : (
              t('duplicate')
            )}
          </p>
        )}
        {phase.kind === 'tracking' && phase.reached !== 'ready' && <p>{t('working')}</p>}
        {phase.kind === 'failed' && (
          <p className={styles['error']}>
            <Icon name="warning" size="sm" />
            {isIntakeErrorCode(phase.code)
              ? t(`errors.${phase.code}`)
              : t(`failure.${phase.code}`, DEMO_NUMBERS)}
          </p>
        )}
      </div>

      {phase.kind === 'tracking' && phase.reached === 'ready' && phase.invoiceId && (
        <Link
          className={styles['review']}
          href={`${endpoints.reviewBefore}${phase.invoiceId}${endpoints.reviewAfter}`}
        >
          {t('openReview')}
          <Icon name="arrowRight" size="sm" />
        </Link>
      )}
    </section>
  );
}
