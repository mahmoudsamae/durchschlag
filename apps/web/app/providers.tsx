'use client';

import { MotionProvider, ToastProvider } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

export function Providers({ children }: { children: ReactNode }) {
  const t = useTranslations('common');
  return (
    <MotionProvider>
      <ToastProvider
        label={t('toastLabel')}
        viewportLabel={t('toastRegion', { hotkey: '{hotkey}' })}
        closeLabel={t('toastClose')}
      >
        {children}
      </ToastProvider>
    </MotionProvider>
  );
}
