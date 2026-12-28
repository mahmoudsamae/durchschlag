import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { BusyView } from '../demo-view';

// Every sandbox is taken (ADR-0006). Nothing was started and the visitor's attempt was not counted.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('demo.busy');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default function DemoBusyPage() {
  return <BusyView />;
}
