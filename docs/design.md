# Design direction

Concept: **"The invoice is paper with data inside."** Every visual decision comes from the domain (paper, ink, stamps, red pen, the German grid), not from current SaaS trends.

Direction: **"Paper and stamp"** with the discipline of a strict German (DIN/Bauhaus) grid. All values live in design tokens, so the direction can change later without touching components.

## What we deliberately avoid

Inter everywhere, purple/indigo gradients, glassmorphism, `rounded-2xl` on everything, gradient-blob heroes, three-feature-card sections, emoji icons, unmodified shadcn defaults.

## Tokens (starting values, to be checked for WCAG AA)

| Token | Value | Use |
|-------|-------|-----|
| `--paper` | `#F4F1EA` | Page background |
| `--sheet` | `#FFFDF8` | Invoice sheets, cards |
| `--ink` | `#1E2A44` | Text, primary actions (Tintenblau) |
| `--ink-muted` | `#5A6378` | Secondary text |
| `--rule` | `#D9D3C7` | Grid lines, borders |
| `--stamp` | `#C8372D` | Errors, red-pen marks |
| `--approved` | `#1F5FAF` | Validation stamp |
| `--marker` | `#F2C230` | Highlight (text marker) for fields needing review |

Dark mode ("Nachtschicht"): dark desk `#14161B`, sheets stay light so invoices still read as paper.

Radius: 2 px (paper has corners). Shadows: one soft paper shadow, no glow. Spacing: 4 px base on a 12-column grid with visible hairline rules where they help reading.

## Type (free, Google Fonts)

| Role | Font |
|------|------|
| Headlines | Newsreader (editorial serif) |
| UI and body | IBM Plex Sans |
| Numbers, amounts, XML, stamps | IBM Plex Mono with tabular figures |

## Signature interactions

1. **X-ray slider:** drag across the invoice to reveal the EN 16931 XML underneath; hovering a field lights up its XML element and vice versa.
2. **Validation stamp:** on a passing KoSIT result, a "GEPRÜFT · EN 16931" stamp lands on the sheet (short, single animation).
3. **Red pen:** validation and check errors are circled on the sheet, with a margin note in plain German and a jump to the field.
4. **The track:** the invoice state machine shown as a physical track; the sheet moves from station to station.

## Rules

- Tokens first, then components.
- Every motion has a meaning; `prefers-reduced-motion` turns it into a fade.
- Amounts always right-aligned with tabular figures.
- WCAG 2.1 AA contrast, full keyboard use, visible focus.
- German UI copy, "Sie" form, short sentences.
