# ADR-0011: Design v2 (fintech look, app shell, motion)

- Status: accepted (session 4b)
- Date: 2026-12-16
- Supersedes the **visual parts** of [ADR-0010](0010-ui-foundation.md): palette, paper grain, serif type, paper-coloured dialog and toast, the rubber stamp. Everything else in ADR-0010 still holds: raw values only in tokens, a contrast test over every painted pair, Radix for dialog and toast, LazyMotion with `m` components, Phosphor through `<Icon>`, self-hosted fonts through `next/font`, the PDF.js safety rules, the X-ray XML from the server, locale and theme in cookies, the Lottie rule.
- Reference: [`docs/design/prototype-v2.html`](../design/prototype-v2.html) (approved by the owner). We took its ideas and built them in our system; no prototype code was copied.

## Context

The owner rejected v1 ("paper and stamp": beige ground, serif headings, a rubber stamp) as dated. The target is a modern, alive fintech app. The constraints from ADR-0010 stay: WCAG 2.1 AA contrast for every painted pair, full keyboard use, reduced motion respected, no request to third parties, German first, no text in components. Two failures during the work shaped the motion rules below: endless paint animations made the e2e suite time out, and running six e2e browsers at once overheated the development laptop.

## Options

1. Refine v1 (keep the paper metaphor, modernise type and colour).
2. Paste the prototype (its CSS and markup) into the app.
3. Rebuild the prototype's ideas with our tokens, components and tests.

Option 1 does not answer the rejection. Option 2 would bring literal colours, three colour worlds, blue XML syntax colours and an inaccessible slider into a codebase whose tests forbid all of them. Option 3 keeps every guard we have.

## Decision

Option 3: a 70/20/10 palette with a lime accent, Geist, a dark brand app shell with a command palette, cards, and a seal; motion limited to compositor properties, visible elements and five seconds.

### Colour (70 / 20 / 10)

- **70 % ground:** `#f1f1ea` / `#0b1310`, panels `#fbfbf7` / `#111c18`, ink `#101a16` / `#ecf1ea`. A dot grid (CSS gradient) replaces the paper grain.
- **20 % brand:** `#12241d` in both themes, for the sidebar, the mobile menu and the X-ray XML pane.
- **10 % accent:** lime `#c6f432` with `#0f1a05` on it. Lime is a fill or a mark, **never text on a light ground**; accent text is `#3f6b00` on light and lime on dark (`--text-accent`). A unit test fails any light-scheme text pair whose foreground resolves to lime.
- Danger and success only for errors and notes. No blue or cyan, no purple gradient: the X-ray tags are mint (`#8fd6a8`) and the active line lime, not the prototype's blue.
- **The invoice paper stays light in dark mode** (`data-surface="sheet"`): a printed invoice is white. Dialog and toast now follow the theme (in v1 they were paper too).
- The contrast test now checks every pair on the page also against the dot colour (the worst pixel under a glyph). That moved four prototype colours: muted text `#5b665f` → `#535d57`, danger `#c4320a` → `#ad2b07`, success `#14803c` → `#0f6a35`, control border to `#737c74` / `#67776f`.

### Type

Geist and Geist Mono (variable fonts) through `next/font/google`: downloaded at build time, served from our origin; the existing e2e test asserts no request leaves for Google. Figures are tabular everywhere money or dates appear.

### App shell

- Desktop: a brand sidebar (logo mark: two offset sheets; navigation with a lime active bar and `aria-current="page"`; a "Demo-Modus" card), and a sticky top bar with breadcrumb, search button, DE|EN and one theme toggle.
- **Only real routes** in the navigation: Start, the three demo invoices, the design system. No placeholder links.
- Phones (below 60 rem): no sidebar; the top bar shows the logo and a menu button that opens a drawer (Radix Dialog) with the same navigation, the three-way theme choice and the language.
- **Command palette (Ctrl/Cmd+K):** Radix Dialog plus our own ARIA combobox and listbox (`aria-activedescendant`, arrows wrap, Enter, Escape, a live result count). No `cmdk`: one dependency less, and Radix already gives focus trap and scroll lock. Pages add their own commands (the review screen adds "Rechnung prüfen", which submits the form, so it passes the same guards as the button).
- Palette and drawer open from a shortcut or a plain button, not a Radix Trigger, so Radix had nowhere to return focus. `useReturnFocus` remembers the opener. jsdom did not show the bug; a browser test does now.
- **Theme toggle:** a plain form posting to the server action (works without JavaScript). With JavaScript the theme switches in the browser at once, a View Transition reveals it in a circle from the button, and the action only stores the cookie. Reduced motion or no View Transition support: instant. The sun/moon icon is pure CSS, so it is right on first paint, including "like the system".
- WCAG 2.5.3: visible text is part of every accessible name ("DE (Deutsch)", "Suchen oder Befehl"); axe had flagged `label-content-name-mismatch`.

### Components

- **Card:** 12 px corners, hairline, two-layer shadow, a 200 px lime spotlight that follows the pointer through two CSS variables (no React re-render); hover devices only, off with reduced motion.
- **Button:** lime primary with an inner highlight, press scale, `loading` (spinner, `aria-busy`, `aria-disabled`, still focusable). Handlers are attached only when needed, so a Button still renders in server components.
- **Inputs:** 42 px, label above, placeholder only as an example; focus is a 2 px ink ring (3:1 everywhere) plus a lime glow. Money right-aligned in mono with "€".
- **AI low confidence:** a gradient border that sweeps twice and the note "✦ KI-gestützt erkannt · bitte prüfen" (announced with the field).
- **Status pill** (`Badge`): shapes kept so meaning never rests on colour; "waiting" states pulse.
- **AnimatedMoney:** totals run to their new value for display only. Money stays integer cents: each frame is `from + trunc((to − from) · p / 1000)` through core's `cents()`, which throws on anything but a safe integer, and the last frame is exactly the value from core. Screen readers get the final value once.
- **Seal:** our own SVG, "GEPRÜFT · EN 16931 · KOSIT" as text on a circular path, a check (or a cross and the rule ID when rejected), stamped in with one ripple. One accessible name, "label, detail", as before.
- **Silent toast:** the verdict also shows a toast, but the page's own live region already announces it, so the toast's text is marked for Radix not to read it again (`silent`). A unit test checks both cases.

### Motion rules

1. **Keyframes change only `transform` and `opacity`.** The compositor runs those without repainting. The first versions of the pulse (`box-shadow`) and the AI border (`background-position`) repainted every frame; with parallel e2e browsers the review spec went from 68 passed in 89 s to 20 failed in 347 s. The AI gradient is now a wide pseudo-element that slides behind a transparent border; the pulse is a scaled copy of the dot.
2. **Only loading indicators loop** (spinner, progress pill, skeleton), and **every loop pauses while it is off screen**: `useInView` (IntersectionObserver) sets `data-inview`, CSS pauses without it. Before hydration nothing runs.
3. **Motion that starts by itself stops within 5 s** (WCAG 2.2.2): two sweeps of 2.4 s, three beats of 1.6 s.
4. **Reduced motion means no animation**, not a fade: overlays, toast, seal, totals, track and theme switch appear in their final state.
5. A unit test (`motion-css.test.ts`) enforces 1–3 over every stylesheet in `packages/ui` and `apps/web/app`.

### Tests

The functional e2e specs run with `reducedMotion: 'reduce'`: they test behaviour, not animation. `visual.spec.ts` turns motion on for the animations that must play (View Transition, seal, sweep only in view) and for the screenshots. Local runs use at most two workers: every worker is a Chromium with PDF.js, and six of them shut the 4-core laptop down twice.

## Consequences

- Easier: one accent rule to remember, the shell gives every later page navigation, search, theme and language for free, the palette is the place for page actions.
- Harder: lime is unusable for text on light ground, so accent text needs its own token; every new animation must fit the motion rules, and the guard test will say so.
- To test from now on: every new painted pair in `contrast-pairs.ts`; every new animation against `motion-css.test.ts`; every new overlay for focus return in a real browser, not only jsdom.
- The first X-ray or "Prüfen" after a server start no longer waits for the e-invoice library: `apps/web/instrumentation.ts` loads it once at start (import only, no request handling; measured in `docs/evidence.md`).
