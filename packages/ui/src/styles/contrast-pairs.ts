import type { Scheme } from './contrast.js';

/**
 * Every foreground/background token pair a component actually paints. When a component starts using a new
 * pair, add it here; the contrast test fails anything below WCAG 2.1 AA.
 *
 * - `text`: body text, 4.5:1 (1.4.3). We do not use the large-text exception.
 * - `ui`: control borders, focus rings and marks, 3:1 (1.4.11).
 * - `schemes`: surfaces follow the theme; the invoice paper (`--surface-sheet`) is always light.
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

const text = (fg: string, bg: string, usedBy: string, schemes = BOTH): ContrastPair => ({
  fg,
  bg,
  kind: 'text',
  schemes,
  usedBy,
});
const ui = (fg: string, bg: string, usedBy: string, schemes = BOTH): ContrastPair => ({
  fg,
  bg,
  kind: 'ui',
  schemes,
  usedBy,
});

export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  // Ground (page, with the dot grid)
  text('--text', '--surface-page', 'body, headings, breadcrumb'),
  text('--text-muted', '--surface-page', 'lead text, state track labels'),
  text('--text-accent', '--surface-page', 'current state label'),
  text('--text-danger', '--surface-page', 'MarginNote, errors'),
  text('--text-success', '--surface-page', 'Badge'),
  ui('--border-control', '--surface-page', 'Button secondary, Checkbox, segmented control'),
  ui('--focus-ring', '--surface-page', 'focus ring'),
  // Panels (cards, inputs, dialog, toast, command palette)
  text('--text', '--surface-raised', 'Card, TextInput, Dialog, Toast'),
  text('--text-muted', '--surface-raised', 'Field help, money suffix, placeholders'),
  text('--text-accent', '--surface-raised', 'AI note, links'),
  text('--text-danger', '--surface-raised', 'Field error'),
  text('--text-success', '--surface-raised', 'Toast success'),
  ui('--border-control', '--surface-raised', 'TextInput, Select'),
  ui('--border-focus', '--surface-raised', 'TextInput :focus border'),
  ui('--focus-ring', '--surface-raised', 'focus ring on a card'),
  text('--text', '--surface-sunken', 'totals box, kbd, active palette option'),
  text('--text-muted', '--surface-sunken', 'totals labels'),
  ui('--border-control', '--surface-sunken', 'inputs on a sunken box'),
  ui('--focus-ring', '--surface-sunken', 'focus ring on a sunken box'),
  ui('--text-accent', '--surface-sunken', 'active command palette option bar, Meter'),
  ui('--text-danger', '--surface-sunken', 'Meter when full'),
  // Brand (sidebar, XML pane)
  text('--text-on-brand', '--surface-brand', 'sidebar, XML pane'),
  text('--text-on-brand-muted', '--surface-brand', 'sidebar nav, demo badge'),
  text('--text-on-brand', '--surface-brand-raised', 'active nav item, demo card'),
  text('--text-on-brand-muted', '--surface-brand-raised', 'demo card text'),
  ui('--accent', '--surface-brand', 'active indicator, focus ring in the sidebar'),
  text('--xml-text', '--surface-brand', 'X-ray values'),
  text('--xml-tag', '--surface-brand', 'X-ray tags'),
  text('--xml-value', '--surface-brand', 'X-ray highlighted line'),
  text('--xml-punct', '--surface-brand', 'X-ray punctuation'),
  // Actions
  text('--action-primary-text', '--action-primary-bg', 'Button primary'),
  text('--action-primary-text', '--action-primary-bg-hover', 'Button primary :hover'),
  text('--action-danger-text', '--action-danger-bg', 'Button danger'),
  text('--action-danger-text', '--action-danger-bg-hover', 'Button danger :hover'),
  // Accent and status fills
  text('--text-on-accent', '--accent', 'BT badge, logo mark, active language'),
  text('--text-accent', '--accent-soft-bg', 'StatusPill, AI field note'),
  text('--text', '--accent-soft-bg', 'highlighted field'),
  text('--text-danger', '--danger-soft-bg', 'Seal rejected note, error toast'),
  text('--text-success', '--success-soft-bg', 'Seal approved note'),
  text('--highlight-text', '--highlight-soft-bg', 'Badge in_review, linked field marker'),
  text('--selection-text', '--highlight-bg', '::selection'),
  // Invoice paper (always light)
  text('--text', '--surface-sheet', 'Sheet, Table, original invoice', PAPER),
  text('--text-muted', '--surface-sheet', 'Sheet captions', PAPER),
  text('--text-danger', '--surface-sheet', 'MarginNote on paper', PAPER),
  text('--text-success', '--surface-sheet', 'Badge on paper', PAPER),
  ui('--border-control', '--surface-sheet', 'controls on paper', PAPER),
  ui('--focus-ring', '--surface-sheet', 'focus ring on paper', PAPER),
];

/**
 * Backgrounds that carry a pattern: pairs on them are also checked against the pattern colour, which is
 * what a glyph pixel sits on where it crosses a dot.
 */
export const PATTERN_SURFACES: ReadonlyMap<string, string> = new Map([
  ['--surface-page', '--pattern-dot'],
]);

/** Backgrounds that never carry text (placeholders, rules, overlays). Exempt from the pair check. */
export const DECORATIVE_BACKGROUNDS: ReadonlySet<string> = new Set([
  '--skeleton',
  '--border-hairline',
  '--overlay',
  '--pattern-dot',
  '--pulse-ring',
  '--gradient-ai',
]);
