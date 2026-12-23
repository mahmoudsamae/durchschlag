'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

const EVERY_MS = 2000;
/** A minute. If Stripe's message has not arrived by then, the page stops asking; the text stays. */
const TIMES = 30;

/** Back from Checkout: the page looks again until the plan has changed. */
export function BillingRefresh({ active }: { readonly active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    let left = TIMES;
    const timer = setInterval(() => {
      left -= 1;
      if (left <= 0) clearInterval(timer);
      router.refresh();
    }, EVERY_MS);
    return () => {
      clearInterval(timer);
    };
  }, [active, router]);
  return null;
}
