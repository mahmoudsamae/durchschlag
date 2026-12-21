'use client';

import { cents as toCents, formatCentsDe } from '@durchschlag/core';
import { AnimatedMoney } from '@durchschlag/ui';

// AnimatedMoney takes a format function, which a server component cannot pass. This wrapper owns the one
// way amounts are written in the app: German format and the euro sign.

const format = (value: number): string => `${formatCentsDe(toCents(value))} €`;

export function Money({ value, className }: { value: number; className?: string | undefined }) {
  return <AnimatedMoney cents={toCents(value)} format={(c) => format(c)} className={className} />;
}
