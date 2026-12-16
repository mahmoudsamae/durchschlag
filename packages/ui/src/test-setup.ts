import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Vitest runs without globals, so Testing Library cannot register its own cleanup.
afterEach(cleanup);

// jsdom has no pointer capture; Radix Toast (swipe to dismiss) calls it on pointer down.
for (const name of ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture'] as const) {
  Object.defineProperty(Element.prototype, name, { configurable: true, value: () => false });
}

// jsdom does not lay out, so it has no scrollIntoView; the command palette scrolls the active option into view.
Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
