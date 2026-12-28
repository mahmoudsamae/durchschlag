'use client';

import { type ReactNode, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

const never = () => () => {};

/** Puts the fixture banner where the shell puts the real one: into the sticky header block. */
export function InHeader({ children }: { readonly children: ReactNode }) {
  const header = useSyncExternalStore(
    never,
    () => document.querySelector('[data-app-header]'),
    () => null,
  );
  return header ? createPortal(children, header) : null;
}
