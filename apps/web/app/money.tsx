'use client';

import { cents as toCents, formatCentsDe } from '@durchschlag/core';
import { AnimatedMoney } from '@durchschlag/ui';

// AnimatedMoney takes a format function, which a server component cannot pass. This wrapper owns the one
// way amounts are written in the app: formatCentsDe (German format, with the euro sign).

export function Money({ value, className }: { value: number; className?: string | undefined }) {
  return <AnimatedMoney cents={toCents(value)} format={formatCentsDe} className={className} />;
}
