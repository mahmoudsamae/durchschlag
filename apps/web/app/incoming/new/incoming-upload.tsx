'use client';

import {
  DEMO_LIMITS,
  INCOMING_MAX_XML_BYTES,
  INTAKE_LIMITS,
  isIncomingRefusalCode,
} from '@durchschlag/core';
import { Button, buttonClassName, Card, formatDateText, Icon } from '@durchschlag/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';

import { DEMO_NUMBERS, isDemoUploadCode } from '../../../lib/demo/limits';
import styles from '../incoming.module.css';

// One file, sent and then followed until the worker has recorded it, found it to be a repeat, or refused it.

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'working'; readonly name: string }
  | { readonly kind: 'duplicate'; readonly receivedAt: string; readonly incomingId: string }
  | { readonly kind: 'failed'; readonly code: string };

const POLL_MS = 1000;
const POLL_LIMIT = 120;

interface Answer {
  readonly documentId?: string;
  readonly duplicate?: boolean;
  readonly outcome?: string;
  readonly code?: string;
  readonly error?: string;
  readonly receivedAt?: string;
  readonly incomingId?: string;
}

async function read(response: Response): Promise<Answer> {
  try {
    return (await response.json()) as Answer;
  } catch {
    return {};
  }
}

export function IncomingUpload({ demo = false }: { readonly demo?: boolean }) {
  const t = useTranslations('incoming.upload');
  const locale = useLocale() === 'en' ? 'en' : 'de';
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const input = useRef<HTMLInputElement>(null);

  const fail = (code: string) => {
    setPhase({ kind: 'failed', code });
  };

  const duplicate = (answer: Answer) => {
    setPhase({
      kind: 'duplicate',
      incomingId: answer.incomingId ?? '',
      receivedAt: formatDateText((answer.receivedAt ?? '').slice(0, 10), locale),
    });
  };

  const send = async (file: File): Promise<void> => {
    if (demo && file.size > DEMO_LIMITS.uploadMaxBytes) {
      fail('demo_too_large');
      return;
    }
    if (file.size > Math.max(INTAKE_LIMITS.maxUploadBytes, INCOMING_MAX_XML_BYTES)) {
      fail('file_too_large');
      return;
    }
    setPhase({ kind: 'working', name: file.name });
    const posted = await fetch('/api/incoming/uploads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
      },
      body: file,
    });
    const accepted = await read(posted);
    if (posted.status !== 202 || !accepted.documentId) {
      fail(accepted.error ?? 'internal');
      return;
    }
    if (accepted.duplicate && accepted.incomingId) {
      duplicate(accepted);
      return;
    }
    for (let i = 0; i < POLL_LIMIT; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const answer = await read(
        await fetch(`/api/incoming/uploads/${accepted.documentId}`, { cache: 'no-store' }),
      );
      if (answer.outcome === 'recorded' && answer.incomingId) {
        router.push(`/incoming/${answer.incomingId}`);
        return;
      }
      if (answer.outcome === 'duplicate') {
        duplicate(answer);
        return;
      }
      if (answer.outcome === 'refused') {
        fail(answer.code ?? 'processing_failed');
        return;
      }
    }
    fail('timeout');
  };

  const start = (file: File | undefined) => {
    if (!file) return;
    send(file).catch(() => {
      fail('network');
    });
  };

  const known = (code: string): string =>
    isIncomingRefusalCode(code) ||
    isDemoUploadCode(code) ||
    code === 'network' ||
    code === 'timeout'
      ? code
      : 'internal';

  return (
    <Card title={t('cardTitle')}>
      <div
        className={styles['drop']}
        onDragOver={(e) => {
          e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (phase.kind !== 'working') start(e.dataTransfer.files[0]);
        }}
      >
        <Icon name="upload" size="lg" tone="muted" />
        <p>{t('drop')}</p>
        <Button
          disabled={phase.kind === 'working'}
          onClick={() => {
            input.current?.click();
          }}
        >
          {t('choose')}
        </Button>
        <input
          ref={input}
          type="file"
          accept=".xml,.pdf,application/xml,text/xml,application/pdf"
          hidden
          data-testid="incoming-file"
          onChange={(e) => {
            start(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <p className={styles['sub']}>{demo ? t('limitsDemo', DEMO_NUMBERS) : t('limits')}</p>
      </div>

      <div role="status">
        {phase.kind === 'working' ? <p>{t('working', { name: phase.name })}</p> : null}
        {phase.kind === 'duplicate' ? (
          <p className={styles['notice']}>
            {t('duplicate', { date: phase.receivedAt })}{' '}
            <Link
              href={`/incoming/${phase.incomingId}`}
              className={buttonClassName({ variant: 'secondary', size: 'sm' })}
            >
              {t('open')}
            </Link>
          </p>
        ) : null}
        {phase.kind === 'failed' ? (
          <p className={styles['notice']} data-tone="problem">
            {t(`errors.${known(phase.code)}` as 'errors.demo_limit', DEMO_NUMBERS)}
          </p>
        ) : null}
      </div>
    </Card>
  );
}
