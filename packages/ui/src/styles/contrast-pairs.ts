import type { Scheme } from './contrast.js';

/**
 * Every foreground/background token pair a component actually paints. When a component starts using a new
 * pair, add it here; the contrast test fails anything below WCAG 2.1 AA.
 *
 * - `text`: body text, 4.5:1 (1.4.3). We do not use the large-text exception.
 * - `ui`: control borders and focus rings, 3:1 (1.4.11).
 * - `schemes`: page surfaces follow the theme; paper surfaces (sheet, dialog, toast) are always light.
 */
export interface ContrastPair {
  readonly fg: string;
  readonly bg: string;
  readonly kind: 'text' | 'ui';
  readonly schemes: readonly Scheme[];
  readonly usedBy: string;
}

const BOTH: readonly Scheme[] = ['light', 'dark'];
const PAPER: readonly Scheme[] = ['light'];

export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  // Page (desk in dark mode)
  {
    fg: '--text',
    bg: '--surface-page',
    kind: 'text',
    schemes: BOTH,
    usedBy: 'body, Field, Table, Checkbox',
  },
  {
    fg: '--text-muted',
    bg: '--surface-page',
    kind: 'text',
    schemes: BOTH,
    usedBy: 'Field help, Badge',
  },
  {
    fg: '--text-danger',
    bg: '--surface-page',
    kind: 'text',
    schemes: BOTH,
    usedBy: 'MarginNote, Badge',
  },
  { fg: '--text-success', bg: '--surface-page', kind: 'text', schemes: BOTH, usedBy: 'Badge' },
  {
    fg: '--text',
    bg: '--surface-raised',
    kind: 'text',
    schemes: BOTH,
    usedBy: 'TextInput, Select',
  },
  {
    fg: '--text-muted',
    bg: '--surface-raised',
    kind: 'text',
    schemes: BOTH,
    usedBy: 'NumberInput suffix',
  },
  {
    fg: '--border-control',
    bg: '--surface-page',
    kind: 'ui',
    schemes: BOTH,
    usedBy: 'Button secondary, Checkbox',
  },
  {
    fg: '--border-control',
    bg: '--surface-raised',
    kind: 'ui',
    schemes: BOTH,
    usedBy: 'TextInput, Select',
  },
  { fg: '--focus-ring', bg: '--surface-page', kind: 'ui', schemes: BOTH, usedBy: 'focus ring' },
  { fg: '--focus-ring', bg: '--surface-raised', kind: 'ui', schemes: BOTH, usedBy: 'focus ring' },
  // Actions
  {
    fg: '--action-primary-text',
    bg: '--action-primary-bg',
    kind: 'text',
    schemes: BOTH,
    usedBy: 'Button primary',
  },
  {
    fg: '--action-primary-text',
    bg: '--action-primary-bg-hover',
    kind: 'text',
    schemes: BOTH,
    usedBy: 'Button primary :hover',
  },
  {
    fg: '--action-danger-text',
    bg: '--action-danger-bg',
    kind: 'text',
    schemes: BOTH,
    usedBy: 'Button danger',
  },
  {
    fg: '--action-danger-text',
    bg: '--action-danger-bg-hover',
    kind: 'text',
    schemes: BOTH,
    usedBy: 'Button danger :hover',
  },
  // Paper surfaces: Sheet, Dialog, Toast (always light)
  {
    fg: '--text',
    bg: '--surface-sheet',
    kind: 'text',
    schemes: PAPER,
    usedBy: 'Sheet, Dialog, Toast, Table',
  },
  {
    fg: '--text-muted',
    bg: '--surface-sheet',
    kind: 'text',
    schemes: PAPER,
    usedBy: 'Sheet, Dialog description',
  },
  {
    fg: '--text-danger',
    bg: '--surface-sheet',
    kind: 'text',
    schemes: PAPER,
    usedBy: 'MarginNote, Stamp (rejected)',
  },
  {
    fg: '--text-success',
    bg: '--surface-sheet',
    kind: 'text',
    schemes: PAPER,
    usedBy: 'Stamp (approved), Badge',
  },
  {
    fg: '--border-control',
    bg: '--surface-sheet',
    kind: 'ui',
    schemes: PAPER,
    usedBy: 'controls on a sheet',
  },
  {
    fg: '--focus-ring',
    bg: '--surface-sheet',
    kind: 'ui',
    schemes: PAPER,
    usedBy: 'focus ring on a sheet',
  },
  // Marker
  {
    fg: '--highlight-text',
    bg: '--highlight-bg',
    kind: 'text',
    schemes: BOTH,
    usedBy: '::selection',
  },
  {
    fg: '--highlight-text',
    bg: '--highlight-soft-bg',
    kind: 'text',
    schemes: BOTH,
    usedBy: 'Badge in_review, marker',
  },
];

/** Backgrounds that carry the paper grain; pairs on them are also checked against the darkened background. */
export const GRAIN_SURFACES: ReadonlySet<string> = new Set(['--surface-page', '--surface-sheet']);

/** Backgrounds that never carry text (placeholders, rules). Exempt from the pair check. */
export const DECORATIVE_BACKGROUNDS: ReadonlySet<string> = new Set([
  '--skeleton',
  '--border-hairline',
  '--overlay',
]);
