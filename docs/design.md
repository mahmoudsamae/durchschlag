# Design direction

Concept: **"The invoice is paper with data inside."** Every visual decision comes from the domain (paper, ink, stamps, red pen, the German grid), not from current SaaS trends.

Direction: **"Paper and stamp"** with the discipline of a strict German (DIN/Bauhaus) grid. All values live in design tokens, so the direction can change later without touching components.

## What we deliberately avoid

Inter everywhere, purple/indigo gradients, glassmorphism, `rounded-2xl` on everything, gradient-blob heroes, three-feature-card sections, emoji icons, unmodified shadcn defaults.

## Tokens

The source of truth is `packages/ui/src/styles/tokens.css` ([ADR-0010](adr/0010-ui-foundation.md)). The values below were checked for WCAG 2.1 AA in prompt 05; changes against the starting values are listed under [Token changes](#token-changes-prompt-05). In code the raw colors carry a `--palette-` prefix (`--palette-ink`); components never use them directly, only the roles (`--text`, `--surface-page`, `--border-control` ...), which follow the theme.

| Token | Value | Use |
|-------|-------|-----|
| `--paper` | `#F4F1EA` | Page background |
| `--sheet` | `#FFFDF8` | Invoice sheets, cards |
| `--ink` | `#1E2A44` | Text, primary actions (Tintenblau) |
| `--ink-muted` | `#5A6378` | Secondary text |
| `--rule` | `#D9D3C7` | Grid lines, borders |
| `--stamp` | `#B8322A` (was `#C8372D`) | Errors, red-pen marks |
| `--approved` | `#1F5FAF` | Validation stamp |
| `--marker` | `#F2C230` | Highlight (text marker) for fields needing review |
| `--rule-strong` | `#857E6E` (new) | Borders of inputs, selects, checkboxes (3:1 against paper and sheet) |

Dark mode ("Nachtschicht"): dark desk `#14161B`, sheets stay light so invoices still read as paper. Text that sits on the desk uses its own light colors:

| Token | Value | Use |
|-------|-------|-----|
| `--desk` | `#14161B` | Page background at night |
| `--desk-raised` | `#1D2027` | Inputs on the desk |
| `--chalk` | `#ECE7DC` | Text on the desk, primary button at night |
| `--chalk-muted` | `#A3A9B6` | Secondary text on the desk |
| `--stamp-on-desk` | `#F28B82` | Errors on the desk |
| `--approved-on-desk` | `#8AB4F8` | Success on the desk |
| `--desk-rule-strong` | `#6B7280` | Control borders on the desk |

Focus ring: `--approved` by day, `--marker` at night.

Radius: 2 px (paper has corners). Shadows: one soft paper shadow, no glow. Paper grain: an inline SVG noise in the `--texture-grain` token, black at most 5 % opacity, on the page and on sheets. Spacing: 4 px base on a 12-column grid with visible hairline rules where they help reading.

## Type (free, Google Fonts)

| Role | Font |
|------|------|
| Headlines | Newsreader (editorial serif) |
| UI and body | IBM Plex Sans |
| Numbers, amounts, XML, stamps | IBM Plex Mono with tabular figures |

## Token changes (prompt 05)

| Token | Starting value | Now | Why |
|-------|----------------|-----|-----|
| `--stamp` | `#C8372D` | `#B8322A` | 4.61:1 on paper, but only 4.13:1 once the paper grain darkens the background. `#B8322A`: 4.73:1 on grained paper, 5.23:1 on a grained sheet |
| `--rule-strong` | (none) | `#857E6E` | `--rule` is 1.47:1 on the sheet: fine for hairlines that only help reading, but form control borders need 3:1 (WCAG 1.4.11). `--rule` stays for hairlines |
| Night text tokens | (none) | see the table above | `--ink-muted` on the desk is 3.01:1; text on the desk needs its own light values |

## Contrast (measured)

Every pair a component paints, from `CONTRAST_PAIRS` in `packages/ui`, computed by `contrast.test.ts` (WCAG 2.1 formula). On `--surface-page` and `--surface-sheet` the ratio is the worse of the plain and the grained background. Paper surfaces are always light, so their pairs are checked in the light scheme only.

| Pair | Scheme | Ratio | Minimum |
|------|--------|-------|---------|
| `--text` on `--surface-page` | light | 11.36 | 4.5 |
| `--text` on `--surface-page` | dark | 14.68 | 4.5 |
| `--text-muted` on `--surface-page` | light | 4.78 | 4.5 |
| `--text-muted` on `--surface-page` | dark | 7.68 | 4.5 |
| `--text-danger` on `--surface-page` | light | 4.73 | 4.5 |
| `--text-danger` on `--surface-page` | dark | 7.58 | 4.5 |
| `--text-success` on `--surface-page` | light | 5.04 | 4.5 |
| `--text-success` on `--surface-page` | dark | 8.59 | 4.5 |
| `--text` on `--surface-raised` | light | 14.05 | 4.5 |
| `--text` on `--surface-raised` | dark | 13.22 | 4.5 |
| `--text-muted` on `--surface-raised` | light | 5.92 | 4.5 |
| `--text-muted` on `--surface-raised` | dark | 6.92 | 4.5 |
| `--border-control` on `--surface-page` | light | 3.21 | 3 |
| `--border-control` on `--surface-page` | dark | 3.74 | 3 |
| `--border-control` on `--surface-raised` | light | 3.97 | 3 |
| `--border-control` on `--surface-raised` | dark | 3.37 | 3 |
| `--focus-ring` on `--surface-page` | light | 5.04 | 3 |
| `--focus-ring` on `--surface-page` | dark | 10.80 | 3 |
| `--focus-ring` on `--surface-raised` | light | 6.23 | 3 |
| `--focus-ring` on `--surface-raised` | dark | 9.73 | 3 |
| `--action-primary-text` on `--action-primary-bg` | light | 14.05 | 4.5 |
| `--action-primary-text` on `--action-primary-bg` | dark | 14.68 | 4.5 |
| `--action-primary-text` on `--action-primary-bg-hover` | light | 17.03 | 4.5 |
| `--action-primary-text` on `--action-primary-bg-hover` | dark | 18.10 | 4.5 |
| `--action-danger-text` on `--action-danger-bg` | light | 5.86 | 4.5 |
| `--action-danger-text` on `--action-danger-bg` | dark | 7.58 | 4.5 |
| `--action-danger-text` on `--action-danger-bg-hover` | light | 7.66 | 4.5 |
| `--action-danger-text` on `--action-danger-bg-hover` | dark | 9.58 | 4.5 |
| `--text` on `--surface-sheet` | light | 12.55 | 4.5 |
| `--text-muted` on `--surface-sheet` | light | 5.29 | 4.5 |
| `--text-danger` on `--surface-sheet` | light | 5.23 | 4.5 |
| `--text-success` on `--surface-sheet` | light | 5.57 | 4.5 |
| `--border-control` on `--surface-sheet` | light | 3.54 | 3 |
| `--focus-ring` on `--surface-sheet` | light | 5.57 | 3 |
| `--highlight-text` on `--highlight-bg` | light | 8.53 | 4.5 |
| `--highlight-text` on `--highlight-bg` | dark | 8.53 | 4.5 |
| `--highlight-text` on `--highlight-soft-bg` | light | 12.18 | 4.5 |
| `--highlight-text` on `--highlight-soft-bg` | dark | 12.18 | 4.5 |

## Signature interactions

1. **X-ray slider:** drag across the invoice to reveal the EN 16931 XML underneath; hovering a field lights up its XML element and vice versa.
2. **Validation stamp:** on a passing KoSIT result, a "GEPRÜFT · EN 16931" stamp lands on the sheet (short, single animation).
3. **Red pen:** validation and check errors are circled on the sheet, with a margin note in plain German and a jump to the field.
4. **The track:** the invoice state machine shown as a physical track; the sheet moves from station to station.

## Review screen (prompt 06, part 2)

Route `/demo/review/[id]` (noindex, demo data only). Screenshots: `docs/screenshots/review-{light,dark}-{desktop,mobile}.jpg`.

- **Layout:** original (PDF.js) left, fields right from 64 rem; below that, two tabs "Original" / "Felder" (WAI-ARIA tabs, arrow keys switch).
- **Field and original:** focusing a field draws a `--marker` box around its value on the PDF; clicking a box on the PDF focuses the field (a pointer shortcut; keyboard users reach every field through the form). Positions come from the PDF.js text content (`lib/review/locate.ts`, unit-tested), searched with the extracted value, not the edited one.
- **Low confidence (below 0.8):** permanent marker stroke on the PDF and the flag "KI-gestützt erkannt · bitte prüfen" on the field, exposed as its accessible description.
- **Red pen:** findings of the core checks appear as `MarginNote`s with the rule ID, the plain German message and "Zum Feld". Checks run 200 ms after the last change; Ctrl+Enter runs them at once and moves focus to the result.
- **Totals:** recomputed by `computeTotals` on every change and shown next to the printed totals. A difference (the bakery demo is off by one cent) is a calm info note with both values; code never changes a printed amount.
- **"Warum?":** a disclosure button next to key fields opens a note from `apps/web/content/legal-notes.ts` with the norm linked to its official source, the Stand date and "Allgemeine Information, keine Rechts- oder Steuerberatung." Unverified notes never render.
- **X-ray:** a slider above the original (`role="slider"`, arrows, Page Up/Down, Home/End) and a handle on the sheet. Left of the handle the paper, right of it the EN 16931 XML of the current draft on a sheet surface, tags in `--text-success` (carbon blue). Focusing or hovering a field highlights its XML line with `--highlight-soft-bg` and its BT badge; hovering an XML line outlines the field, clicking it focuses the field. Keyboard steps glide; with reduced motion the reveal is not animated.
- **Stamp:** "Prüfen" runs the real pipeline. Passed: the `--approved` stamp "GEPRÜFT · EN 16931" lands once on the result sheet (press, then the ink settles; reduced motion: a fade). Rejected: the `--stamp` "ABGELEHNT" with the first rule id, and red-pen notes for every finding. Services unreachable: a calm sentence, never a stamp.
- **One word per meaning:** the human review step (state `reviewed`) is "Bestätigt" / "Confirmed" on the track and in badges; "GEPRÜFT" belongs only to the official validation stamp (KoSIT and Mustang).
- **State track:** the core states as stations, a vertical list on phones and a horizontal track from 44 rem of width. Passed stations carry a small stamp (double ring in `--text-success`), the current one the text marker; the rail is inked only where the sheet went. Failure branches hang below their station with a dashed line and turn red-pen when current; cancellation is a regular branch. The sheet icon slides to the current station.
- **Dates:** our own `DateInput` (packages/ui) instead of the browser's date picker, whose format follows the browser, not the page: "14.12.2026" in German, "14/12/2026" in English, ISO in the form. Parsing is integer arithmetic only (no `Date`), so no time zone moves a day; 29.02. exists only in leap years. An impossible date keeps its text, is marked `aria-invalid` and gets a plain message through `Field`. Playwright runs with `de-DE` and `Europe/Berlin`.
- **Keyboard:** Tab order is form order, Enter moves to the next field (never submits), Ctrl+Enter = "Prüfen".

## Rules

- Tokens first, then components.
- Every motion has a meaning; `prefers-reduced-motion` turns it into a fade.
- Amounts always right-aligned with tabular figures.
- WCAG 2.1 AA contrast, full keyboard use, visible focus.
- German UI copy, "Sie" form, short sentences.
