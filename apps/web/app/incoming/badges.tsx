'use client';

import type { IncomingStatus, IncomingVerdict } from '@durchschlag/core';
import { Badge, type BadgeProps } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';

// The badge of the design system knows the states of an outgoing invoice; a received one borrows the tone that
// means the same (waiting for a person, confirmed, done, problem) under its own label.

const STATUS_TONE: Readonly<Record<IncomingStatus, BadgeProps['state']>> = {
  received: 'in_review',
  checked: 'reviewed',
  paid: 'finalized',
};

const VERDICT_TONE: Readonly<Record<IncomingVerdict, BadgeProps['state']>> = {
  pending: 'extracting',
  valid: 'validated',
  invalid: 'validation_failed',
  not_checkable: 'uploaded',
  unavailable: 'uploaded',
};

export function StatusBadge({ status }: { status: IncomingStatus }) {
  const t = useTranslations('incoming.status');
  return <Badge state={STATUS_TONE[status]} label={t(status)} />;
}

export function VerdictBadge({ verdict }: { verdict: IncomingVerdict }) {
  const t = useTranslations('incoming.verdict');
  return <Badge state={VERDICT_TONE[verdict]} label={t(verdict)} />;
}
