# Design direction

Design v2 ([ADR-0011](adr/0011-design-v2.md)): **a modern, alive fintech app.** A calm ground, a deep brand green for the frame, and one vivid lime accent for the thing that matters on each screen. The approved reference is [`design/prototype-v2.html`](design/prototype-v2.html); its ideas are rebuilt in our tokens and components, not copied. v1 ("paper and stamp", ADR-0010) is history; what stays from it is the discipline: raw values only in tokens, every painted pair contrast-checked, keyboard first.

## What we deliberately avoid

Blue or cyan, purple or indigo gradients, glassmorphism everywhere, `rounded-2xl` on everything, gradient-blob heroes, three-feature-card sections, emoji icons, unmodified kit defaults, lime as text on a light ground, endless animation.

## Tokens (70 / 20 / 10)

All raw values live in `packages/ui/src/styles/tokens.css`; components use roles only (a test fails any literal colour in a component stylesheet).

| Share | Role | Light | Dark |
|-------|------|-------|------|
| 70 % ground | `--surface-page` | `#f1f1ea` | `#0b1310` |
| | `--surface-raised` (cards, inputs, dialog) | `#fbfbf7` | `#111c18` |
| | `--surface-sunken` (totals, result box) | `#f5f5ef` | `#16231e` |
| | `--text` / `--text-muted` | `#101a16` / `#535d57` | `#ecf1ea` / `#93a39a` |
| | `--border-control` | `#737c74` | `#67776f` |
| | `--pattern-dot` (dot grid) | `#dcdfd2` | `#182620` |
| 20 % brand | `--surface-brand` (sidebar, menu, XML pane) | `#12241d` | `#12241d` |
| | `--text-on-brand` / muted | `#e9f2ec` / `#8fa89b` | same |
| 10 % accent | `--accent` (fills, marks) | `#c6f432` | `#c6f432` |
| | `--text-on-accent` | `#0f1a05` | `#0f1a05` |
| | `--text-accent` (accent as text) | `#3f6b00` | `#c6f432` |
| Status | `--text-danger` / `--text-success` | `#ad2b07` / `#0f6a35` | `#ff8a66` / `#4ade80` |
| Paper | `--surface-sheet` (the invoice, always light) | `#ffffff` | `#ffffff` |

Shape: radius 6 / 8 / 12 px, controls 42 px, two-layer soft shadow. Spacing on a 4 px grid. Motion tokens: `--duration-fast` 120 ms, `-base` 200, `-slow` 320, `-seal` 520, `-count` 600 (mirrored in `motion.ts`, a test keeps them equal).

## Type

Geist for interface and headings, Geist Mono for amounts, dates, rule IDs and XML, both with tabular figures. Self-hosted through `next/font` (downloaded at build time); the browser never contacts Google, and an e2e test checks every request.

## Contrast (measured)

`pnpm --filter @durchschlag/ui exec vitest run src/styles/contrast.test.ts` with `PRINT_CONTRAST=1` prints this table from the same data the test checks. Text needs 4.5:1, borders, focus rings and marks 3:1. Pairs on `--surface-page` are measured against the worse of the ground and the dot colour. The dot check moved four prototype colours to darker values (muted text, danger, success, control border).

| Pair | Scheme | Ratio | Minimum |
|------|--------|-------|---------|
| `--text` on `--surface-page` | light | 13.14 | 4.5 |
| `--text` on `--surface-page` | dark | 13.72 | 4.5 |
| `--text-muted` on `--surface-page` | light | 5.06 | 4.5 |
| `--text-muted` on `--surface-page` | dark | 5.94 | 4.5 |
| `--text-accent` on `--surface-page` | light | 4.69 | 4.5 |
| `--text-accent` on `--surface-page` | dark | 12.26 | 4.5 |
| `--text-danger` on `--surface-page` | light | 4.97 | 4.5 |
| `--text-danger` on `--surface-page` | dark | 6.79 | 4.5 |
| `--text-success` on `--surface-page` | light | 4.96 | 4.5 |
| `--text-success` on `--surface-page` | dark | 9.01 | 4.5 |
| `--border-control` on `--surface-page` | light | 3.19 | 3 |
| `--border-control` on `--surface-page` | dark | 3.32 | 3 |
| `--focus-ring` on `--surface-page` | light | 4.69 | 3 |
| `--focus-ring` on `--surface-page` | dark | 12.26 | 3 |
| `--text` on `--surface-raised` | light | 17.14 | 4.5 |
| `--text` on `--surface-raised` | dark | 15.24 | 4.5 |
| `--text-muted` on `--surface-raised` | light | 6.59 | 4.5 |
| `--text-muted` on `--surface-raised` | dark | 6.60 | 4.5 |
| `--text-accent` on `--surface-raised` | light | 6.11 | 4.5 |
| `--text-accent` on `--surface-raised` | dark | 13.62 | 4.5 |
| `--text-danger` on `--surface-raised` | light | 6.48 | 4.5 |
| `--text-danger` on `--surface-raised` | dark | 7.55 | 4.5 |
| `--text-success` on `--surface-raised` | light | 6.46 | 4.5 |
| `--text-success` on `--surface-raised` | dark | 10.02 | 4.5 |
| `--border-control` on `--surface-raised` | light | 4.16 | 3 |
| `--border-control` on `--surface-raised` | dark | 3.69 | 3 |
| `--border-focus` on `--surface-raised` | light | 17.14 | 3 |
| `--border-focus` on `--surface-raised` | dark | 15.24 | 3 |
| `--focus-ring` on `--surface-raised` | light | 6.11 | 3 |
| `--focus-ring` on `--surface-raised` | dark | 13.62 | 3 |
| `--text` on `--surface-sunken` | light | 16.24 | 4.5 |
| `--text` on `--surface-sunken` | dark | 14.18 | 4.5 |
| `--text-muted` on `--surface-sunken` | light | 6.25 | 4.5 |
| `--text-muted` on `--surface-sunken` | dark | 6.14 | 4.5 |
| `--border-control` on `--surface-sunken` | light | 3.95 | 3 |
| `--border-control` on `--surface-sunken` | dark | 3.44 | 3 |
| `--focus-ring` on `--surface-sunken` | light | 5.79 | 3 |
| `--focus-ring` on `--surface-sunken` | dark | 12.67 | 3 |
| `--text-accent` on `--surface-sunken` | light | 5.79 | 3 |
| `--text-accent` on `--surface-sunken` | dark | 12.67 | 3 |
| `--text-on-brand` on `--surface-brand` | light | 14.18 | 4.5 |
| `--text-on-brand` on `--surface-brand` | dark | 14.18 | 4.5 |
| `--text-on-brand-muted` on `--surface-brand` | light | 6.36 | 4.5 |
| `--text-on-brand-muted` on `--surface-brand` | dark | 6.36 | 4.5 |
| `--text-on-brand` on `--surface-brand-raised` | light | 12.14 | 4.5 |
| `--text-on-brand` on `--surface-brand-raised` | dark | 12.14 | 4.5 |
| `--text-on-brand-muted` on `--surface-brand-raised` | light | 5.44 | 4.5 |
| `--text-on-brand-muted` on `--surface-brand-raised` | dark | 5.44 | 4.5 |
| `--accent` on `--surface-brand` | light | 12.65 | 3 |
| `--accent` on `--surface-brand` | dark | 12.65 | 3 |
| `--xml-text` on `--surface-brand` | light | 14.18 | 4.5 |
| `--xml-text` on `--surface-brand` | dark | 14.18 | 4.5 |
| `--xml-tag` on `--surface-brand` | light | 9.53 | 4.5 |
| `--xml-tag` on `--surface-brand` | dark | 9.53 | 4.5 |
| `--xml-value` on `--surface-brand` | light | 12.65 | 4.5 |
| `--xml-value` on `--surface-brand` | dark | 12.65 | 4.5 |
| `--xml-punct` on `--surface-brand` | light | 6.36 | 4.5 |
| `--xml-punct` on `--surface-brand` | dark | 6.36 | 4.5 |
| `--action-primary-text` on `--action-primary-bg` | light | 14.00 | 4.5 |
| `--action-primary-text` on `--action-primary-bg` | dark | 14.00 | 4.5 |
| `--action-primary-text` on `--action-primary-bg-hover` | light | 12.20 | 4.5 |
| `--action-primary-text` on `--action-primary-bg-hover` | dark | 12.20 | 4.5 |
| `--action-danger-text` on `--action-danger-bg` | light | 6.48 | 4.5 |
| `--action-danger-text` on `--action-danger-bg` | dark | 8.14 | 4.5 |
| `--action-danger-text` on `--action-danger-bg-hover` | light | 8.42 | 4.5 |
| `--action-danger-text` on `--action-danger-bg-hover` | dark | 9.86 | 4.5 |
| `--text-on-accent` on `--accent` | light | 14.00 | 4.5 |
| `--text-on-accent` on `--accent` | dark | 14.00 | 4.5 |
| `--text-accent` on `--accent-soft-bg` | light | 5.76 | 4.5 |
| `--text-accent` on `--accent-soft-bg` | dark | 10.94 | 4.5 |
| `--text` on `--accent-soft-bg` | light | 16.16 | 4.5 |
| `--text` on `--accent-soft-bg` | dark | 12.24 | 4.5 |
| `--text-danger` on `--danger-soft-bg` | light | 5.94 | 4.5 |
| `--text-danger` on `--danger-soft-bg` | dark | 7.39 | 4.5 |
| `--text-success` on `--success-soft-bg` | light | 6.01 | 4.5 |
| `--text-success` on `--success-soft-bg` | dark | 9.17 | 4.5 |
| `--highlight-text` on `--highlight-soft-bg` | light | 16.16 | 4.5 |
| `--highlight-text` on `--highlight-soft-bg` | dark | 12.24 | 4.5 |
| `--selection-text` on `--highlight-bg` | light | 14.00 | 4.5 |
| `--selection-text` on `--highlight-bg` | dark | 14.00 | 4.5 |
| `--text` on `--surface-sheet` | light | 17.78 | 4.5 |
| `--text-muted` on `--surface-sheet` | light | 6.84 | 4.5 |
| `--text-danger` on `--surface-sheet` | light | 6.72 | 4.5 |
| `--text-success` on `--surface-sheet` | light | 6.70 | 4.5 |
| `--border-control` on `--surface-sheet` | light | 4.32 | 3 |
| `--focus-ring` on `--surface-sheet` | light | 6.34 | 3 |

## App shell

- **Desktop:** brand sidebar (logo mark: two offset sheets, the original and its carbon copy), navigation with a lime bar on the current page. A sticky top bar with breadcrumb, "Suchen oder Befehl" (Ctrl/Cmd+K), DE|EN and one theme toggle. A quiet dot grid on the ground.
- **Phones (below 60 rem):** no sidebar; logo, menu, search and theme in the top bar. The menu is a drawer with the same navigation, the three-way theme ("Wie System", "Tag", "Nachtschicht") and the language.
- **Navigation lists only routes that exist.**
- **Command palette:** pages, appearance, language, and the commands of the current page. Combobox and listbox semantics; Escape returns focus to where it was.
- **Theme toggle:** sun ↔ moon morph in CSS; the new theme is revealed in a circle from the button (View Transition). Works without JavaScript as a plain form.

Screenshot: `docs/screenshots/palette-{light,dark}-{desktop,mobile}.jpg`.

## Signature interactions

1. **X-ray:** drag the handle (or use the slider above the original: arrows, Page Up/Down, Home/End). Right of the glowing lime scan line lies the EN 16931 XML of the current draft on the brand green: tags in mint, the linked line in lime with its BT badge in the accent. Field and XML link both ways.
2. **Seal:** "Prüfen" runs KoSIT and Mustang. Passed: a green seal "GEPRÜFT · EN 16931 · KOSIT" with a check stamps in with one ripple, and a toast confirms. Rejected: a red seal with the first rule ID, plain German notes for every finding, "Zum Feld". Services unreachable: a calm sentence, never a seal.
3. **Totals that count:** the computed totals run to their new value after an edit (display only, integer cents, exact last frame).
4. **The state track:** the core states as progress bars; passed segments filled, the current one filling up in the accent, failure branches below their station.

## Guided tour and first steps

Screenshots: `docs/screenshots/{tour-1-start,tour-3-check,onboarding-checklist,demo-banner-scrolled,operator}-{light,dark}.png`.

- **Tour:** seven steps on the real pages, each with one sentence on the law or on safety; four link the legal note. The target keeps its light, the rest is dimmed, the card sits beside it; on phones the card is a sheet at the bottom. A missing target gives a centred card, never a dead end.
- **Starts once**, in a new sandbox or after the first sign-in. Finish, Escape and the cross all count as done, stored per user on the server. Again from "Hilfe" in the top bar or from the command palette.
- **Keyboard and screen reader:** a dialog with a focus trap, arrow keys to move, the step is announced, focus returns to where it was. Reduced motion: the card and the page jump instead of sliding.
- **Checklist:** real companies only. Items tick from the data, not from clicks; "Team einladen" is optional. What a role cannot do has no link. It disappears when everything is done or dismissed.
- **Demo banner:** one sticky block with the top bar. Its measured height is `--header-height`, so nothing with focus hides behind it.
- **Honest figures:** the time KPI needs five invoices of the month and leaves out prepared demo invoices. Events of the same minute form one group with one time; the audit chain is untouched.

## Review screen

Route `/invoices/[id]/review`; with fixtures `/styleguide/review/[id]` (browser tests only). Screenshots: `docs/screenshots/review-{light,dark}-{desktop,mobile}.jpg`, `review-xray-*`, `review-seal-{approved,rejected}-*`, `review-track-*`.

- **Layout:** two cards from 64 rem, "Original" (PDF.js, sticky) and "Erkannte Felder" with an error count; below 64 rem two tabs.
- **Field and original:** focusing a field marks its value on the PDF; clicking a mark focuses the field.
- **Low confidence (below 0.8):** a mark on the PDF, a sweeping accent border on the field and "✦ KI-gestützt erkannt · bitte prüfen" as its accessible description.
- **Errors:** a danger border and a note with the rule ID, the plain German message and "Zum Feld". Checks run 200 ms after the last change; Ctrl+Enter (or the palette) runs "Prüfen" and moves focus to the result.
- **Totals:** computed by core next to the printed totals; a difference is a calm note with both values; code never changes a printed amount.
- **"Warum?":** a disclosure with the norm, its official source, the Stand date and "Allgemeine Information, keine Rechts- oder Steuerberatung."
- **One word per meaning:** "Bestätigt" for the human review step, "GEPRÜFT" only for the official validation (the seal).
- **Dates:** our own `DateInput` ("14.12.2026" / "14/12/2026", integer arithmetic, no time zone shift).
- **Keyboard:** Tab order is form order, Enter moves to the next field, Ctrl+Enter checks.

## Company pages (list, dashboard, settings, sign-in)

Polish 14 brought the pages of sessions 7.1 to 7.3 onto the same components. Before and after screenshots (light and dark, desktop and 390 px): `docs/screenshots/polish-14/`.

- **One frame, one header.** `PageFrame` (width `narrow` 30 rem for sign-in, `form` 48 rem for settings, `wide` 72 rem for list, dashboard and team) and `PageHeader` (kicker, title row with the page's actions, intro) in `apps/web/app/components/page-header.tsx`. No page styles its own masthead.
- **Sidebar when signed in with a company:** Unternehmen (Übersicht, Rechnungen, Hochladen), Einstellungen (Stammdaten, Nummernkreise, Vorlagen, Team), then System. A demo sandbox has the same sidebar; a banner above every page says that the data is invented, how much time is left, and offers a fresh start ([ADR-0006](adr/0006-demo-sandbox-per-visitor.md)). "Rechnung hochladen" appears once. Signed out, or signed in without a company: unchanged.
- **One primary action per view.** The list has "Rechnung hochladen" (lime) and a secondary "Exportieren"; the export dialog has its own primary "Export erstellen". Navigation to a page is a link in the look of a button (`buttonClassName`), never a button inside a link.
- **Invoice list:** one toolbar (search, status, type, from, to, format) as a GET form; below 48 rem the filters sit in a `Drawer` behind one "Filter" button. Dates are our `DateInput` (14.12.2026 / 14/12/2026) and travel as ISO. Sorting is a link in the header cell of number, date and total with `aria-sort`. Money is right-aligned in Geist Mono (`formatCentsDe` already carries the euro sign), status is a `Badge`, the number a link; the header is sticky inside the table frame; rows have `Checkbox`es and a selection bar with a count and bulk actions. Empty and loading states (`Skeleton`).
- **Export:** one "Exportieren" button opens a `Dialog`: range (two dates) or the selection, GoBD-ZIP or CSV; the honest CSV label ("DATEV-ähnlich, kein zertifiziertes DATEV-Format") stays next to the choice; recent exports and their download are inside.
- **Dashboard:** four KPI cards (the money one counts up with `AnimatedMoney`), an onboarding hint as a card, activity with an icon per area and a relative time (`<time>` with the exact time as title).
- **No raw controls in pages.** `apps/web/app/no-raw-controls.test.ts` fails on a raw `<select>`, `<input type="date">`, `<input type="checkbox">` or `<table>` (the review screen's totals box is the one named exception).
- **Fixture pages for the browser tests:** `/styleguide/pages/{list,list-empty,list-filtered,dashboard,settings}` render the same view components (`InvoiceList`, `DashboardView`, `CompanyView`) with fictitious static data, so Playwright and axe cover them in CI without a database or a sign-in (`e2e/pages.spec.ts`). They answer 404 with `DEPLOY_ENV=production` (`lib/fixtures/guard.ts`, tested).

## Motion

- Keyframes animate only `transform` and `opacity`.
- Only loading indicators loop, and they pause while off screen (`useInView`).
- Motion that starts by itself stops within 5 s (WCAG 2.2.2).
- `prefers-reduced-motion: reduce` turns every animation off; nothing fades either.
- `motion-css.test.ts` enforces the first three for every stylesheet.

## Rules

- Tokens first, then components; a new painted pair goes into `contrast-pairs.ts`.
- Lime is a fill or a mark, never text on a light ground.
- Amounts right-aligned in mono with tabular figures.
- WCAG 2.1 AA contrast, full keyboard use, visible focus, visible text inside every accessible name.
- German UI copy, "Sie" form, short sentences, no exclamation marks.
