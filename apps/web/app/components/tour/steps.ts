import type { LegalNoteId } from '../../../content/legal-notes';

// The guided tour (design.md): which page each step stands on and what it points at. Pure data, no text: the sentences
// are in messages/*.json under `tour.steps`, the law behind them in content/legal-notes.ts.

export type TourStepId = 'upload' | 'why' | 'check' | 'xray' | 'number' | 'files' | 'incoming';

/** Addresses of the example documents of this company; null when it has none yet. */
export interface TourPages {
  readonly start: string;
  readonly review: string | null;
  readonly invoice: string | null;
  readonly incoming: string | null;
}

export interface TourStep {
  readonly id: TourStepId;
  /** Null: no example yet. The step then explains without pointing at anything. */
  readonly href: string | null;
  /** CSS selectors, best first. The first one with a visible match wins. */
  readonly targets: readonly string[];
  readonly note?: LegalNoteId;
}

export const tourSteps = (pages: TourPages): readonly TourStep[] => [
  {
    id: 'upload',
    href: pages.start,
    targets: ['[data-tour="upload"]'],
    note: 'einvoice-obligation',
  },
  {
    id: 'why',
    href: pages.review,
    targets: ['[data-why="delivery-date"]', '[data-why]'],
    note: 'delivery-date',
  },
  { id: 'check', href: pages.review, targets: ['[data-tour="check"]'] },
  { id: 'xray', href: pages.review, targets: ['[data-tour="xray"]'] },
  {
    id: 'number',
    href: pages.invoice,
    targets: ['[data-tour="number"]'],
    note: 'invoice-number',
  },
  { id: 'files', href: pages.invoice, targets: ['[data-tour="files"]'], note: 'retention' },
  { id: 'incoming', href: pages.incoming, targets: ['[data-tour="bank-warning"]'] },
];

/** Below 64rem the review shows one pane at a time: the pane the step needs. */
export const reviewPane = (step: TourStepId | null): 'original' | 'fields' | null =>
  step === 'xray' ? 'original' : step === 'why' || step === 'check' ? 'fields' : null;
