# ADR-0010: UI foundation

- Status: accepted (prompt 05, session 4 part 1); superseded in part by [ADR-0011](0011-design-v2.md): the visual parts (palette, paper grain, serif type, paper-coloured dialog and toast, the stamp)
- Date: 2026-12-15
- Builds on [design.md](../design.md) ("paper with data inside") and the language rules in [tech-decisions.md](../tech-decisions.md#language-and-voice).

## Context

`packages/ui` and the `/styleguide` route are the visual base for the review screen, the X-ray slider, the stamp and the track (prompts 11 and 12). The product must not look like a generic AI-generated SaaS, must meet WCAG 2.1 AA, must work with keyboard only and with reduced motion, and must not send visitor data to third parties (fonts). German is the default language, English a toggle, and no UI text lives in components.

## Options

Styling: (1) Tailwind + shadcn/ui, (2) a component kit (MUI, Mantine), (3) CSS custom properties + CSS Modules with headless primitives only where accessibility is hard.

Fonts: (1) Google Fonts CDN, (2) `next/font/google` (downloaded at build time, served from our origin), (3) font files committed by hand.

Locale: (1) locale in the URL (`/de`, `/en`) with middleware, (2) a cookie, no locale in the URL.

## Decision

**Tokens as CSS custom properties, components styled with CSS Modules, Radix only for Dialog and Toast, fonts through `next/font/google`, next-intl with a cookie locale, Motion through LazyMotion, Phosphor icons behind our own `Icon`.**

### Styling

- All raw values live in `packages/ui/src/styles/tokens.css`. Components use semantic roles (`--text`, `--surface-page`, `--border-control` ...) only; a unit test fails any literal color in a component stylesheet and any text/background role that is not in the checked pair list.
- No Tailwind, no shadcn, no component kit: their defaults are exactly the look `design.md` rules out, and overriding a kit costs more than writing 16 small components.
- Headless primitives only where accessibility is hard: **Radix Dialog** (focus trap, Escape, scroll lock, aria wiring) and **Radix Toast** (live region, F8 hotkey, swipe). Select stays a **native `<select>`**: it is accessible on every platform including mobile pickers, so a custom listbox would add code and risk for nothing. All styling is ours.
- Themes use `color-scheme` and `light-dark()`. Day is the default, "Nachtschicht" puts a dark desk (`#14161B`) behind sheets that stay light. Browsers resolve `light-dark()` inside a custom property where the property is declared, not where it is used, so the role tokens are declared on `:root` **and** on every paper surface (`[data-surface='sheet']`, which also sets `color-scheme: light`). A unit test and an e2e test guard this; the first build had dark labels on a light sheet before the fix.
- Paper grain is an inline SVG noise filter inside the `--texture-grain` token (no image file, no request). The contrast test reads its opacity from the data URI and checks every pair also against the darkened background.

### Contrast

Every foreground/background pair a component actually paints is listed in `CONTRAST_PAIRS` (`packages/ui/src/styles/contrast-pairs.ts`). The test resolves each pair from `tokens.css` per scheme and fails anything below 4.5:1 (text) or 3:1 (borders, focus rings). Token changes made for this are recorded in `design.md`.

### Fonts

Newsreader, IBM Plex Sans and IBM Plex Mono through `next/font/google`: the files are downloaded **at build time** and served from `/_next/static/media`. The browser never contacts Google. Embedding Google Fonts from Google's servers passes the visitor's IP address to Google without a legal basis; LG München I, judgment of 20.01.2022, 3 O 17493/20, awarded damages for exactly that. An e2e test records every request on `/styleguide` and fails on any host other than our own. Amounts use `font-variant-numeric: tabular-nums`.

### Text and locale

- next-intl, German default, English toggle, messages in `apps/web/messages/{de,en}.json`. Components take all text as props; a unit test checks that both files have the same keys, no empty strings and no exclamation marks.
- **The app keeps the locale in a cookie** (no locale in the URL, no middleware). The app is behind a login later and is not indexed, so URLs per language bring nothing there.
- **Public marketing pages get `/de` and `/en` URLs with `hreflang` in session 9** (prompt 18), because search engines need one URL per language. That change adds locale routing for those pages only.
- The theme is a second cookie. Both are set by server actions from plain forms, so the switches work without JavaScript. Unknown values fall back to the defaults.

### Motion

- `motion` (motion.dev) with **`LazyMotion` + `m` components** and `strict`, so the full `motion` component cannot slip in. The `domAnimation` features are **loaded asynchronously** after hydration; our components animate only after a user action or a state change, so nothing on first paint waits for them.
- Animated: Stamp (lands with a short press, then the ink settles), Dialog, Toast, Badge state change. Durations come from the motion tokens (`--duration-*` in CSS, `DURATION_MS` in `motion.ts`, kept equal by a test).
- Reduced motion: `MotionConfig reducedMotion="user"` plus `useReducedMotion()` in each component, which switches to opacity-only fades. An e2e test samples the dialog's transform with reduced motion (always `none`; without it, it moves from 7 px to 0).

### Icons and illustrations

- One icon set: **`@phosphor-icons/react`**, weights `regular` (UI) and `thin` (large, quiet places). No react-icons, no Lucide. Everything goes through `<Icon name>` in `packages/ui`, the only file that imports Phosphor, so the set can be swapped in one place. We use the `/ssr` entry: it needs no React context and renders in server components.
- Phosphor's type declarations use extensionless relative imports that do not resolve under `NodeNext`. `packages/ui` therefore uses `moduleResolution: "Bundler"`: it is browser code that is only ever consumed through a bundler (Next.js, Vitest). Our own imports keep their `.js` extensions.
- The Stamp is our own SVG (double frame, mono letters, ink texture from an SVG filter), not a stock illustration.
- **No Lottie for now.** Later, Lottie is allowed for at most **2** illustrations, each **lazy-loaded** and each with a **checked license** recorded in the pull request that adds it.

### Bundle

First Load JS of `/styleguide` is measured with `apps/web/scripts/measure-first-load.mjs` (Next.js 16 no longer prints it) and recorded in `docs/evidence.md` before and after Motion and Phosphor.

### PDF viewer (review screen)

The review screen shows the original with **PDF.js** (`pdfjs-dist` 6.5.438), because its text layer gives the position of every printed value, which an `<iframe>` or `<object>` does not.

- **Lazy:** the viewer is a `next/dynamic` import with `ssr: false`, and `pdfjs-dist` itself is imported inside the effect. No other route pays for it; the review route's first load is +0.3 kB over `/styleguide` (docs/evidence.md).
- **Self-hosted worker:** `scripts/copy-pdf-worker.mjs` copies `pdf.worker.min.mjs` from the pinned package into `public/pdfjs/` before `next build` and `next dev` (gitignored). An e2e test asserts 0 requests to any other host and that the worker comes from `/pdfjs/`.
- **No script execution (CVE-2024-4367 class):** scripting is never enabled (`enableScripting` defaults to `false` and is not passed), no annotation layer or scripting sandbox is loaded, annotations are not drawn (`AnnotationMode.DISABLE`), XFA is off (`enableXfa: false`).
- **`isEvalSupported` is not set, on purpose.** The plan was `isEvalSupported: false`. PDF.js 6 removed the eval-based font path that CVE-2024-4367 abused, and the option with it: `isEvalSupported` occurs 0 times in `build/pdf.mjs`, `build/pdf.worker.mjs` and `types/src/display/api.d.ts` of 6.5.438, so passing it would be a type error and a no-op. Instead, `lib/pdfjs-safety.test.ts` asserts that the shipped `pdf.min.mjs` and `pdf.worker.min.mjs` contain no `new Function(`, no `eval(` and no `isEvalSupported`, and that the installed version equals the pinned one. A downgrade to a version with the eval path fails the test; then set the option again.
- Only fictitious demo PDFs (generated by `scripts/build-demo.mts`) are shown. Uploaded PDFs reach the viewer only after the safe-intake checks of a later prompt.

### X-ray (review screen)

- **XML on the server.** `@e-invoice-eu/core` imports `fs`, `child_process`, `path` and `url` and bundles pdf-lib, xlsx and ajv (473 kB ESM before its dependencies); `packages/einvoice` also uses `node:crypto`. It is not browser-safe, so the X-ray gets the XML of the current draft from a server action (`xrayXml`). The action validates the form with zod (size caps), rebuilds the invoice with the same pure `evaluate` and takes seller, payment and IBAN from the demo's master data (ADR-0001). It calls no external service. `@e-invoice-eu/core` is listed in `serverExternalPackages`.
- **Lazy.** Slider and XML pane are a `next/dynamic` chunk; the action runs only while the handle is pulled, debounced 300 ms after an edit.
- **Placeholder number.** A draft has no BT-1 (ADR-0005) and the mapping refuses an invoice without one, so the demo shows and checks the draft as `ENTWURF`; the UI says so.
- **Format.** ZUGFeRD in the EN 16931 profile; a unit test asserts the GuidelineID `urn:cen.eu:en16931:2017` for every demo (AGENTS.md rule 8).
- **Linking.** `lib/review/xray-map.ts` maps the pretty-printed CII lines to form paths and Business Terms, unit-tested against the golden files. The XML is rendered as React text, never as HTML.

### Validation stamp ("Prüfen")

- **Real pipeline, on the server.** The server action `checkDraft` first runs the same `evaluate` the screen shows; any error finding (including BR-CO-15/16 on the printed totals, which the pipeline itself never sees) rejects with our own rule. Only an error-free draft goes to `buildEInvoice(…, 'zugferd')`: core checks → XML → KoSIT → Gotenberg → Mustang (ADR-0009). Passed: the `--approved` stamp "GEPRÜFT · EN 16931" lands once. Rejected: "ABGELEHNT" with the first rule id and red-pen notes for every error. A service that cannot be reached (or throws) is `unavailable`: a calm message, never a stamp.
- **Load guard.** At most 2 pipeline runs at once per server process; a third gets the calm "busy" message ("Gerade laufen viele Prüfungen …") and no stamp. Input is capped by the zod schema (50 lines, 10 allowances/charges, string limits) and Next's 1 MB action body limit. Nothing about the invoice is logged. Per-visitor rate limiting is not done here; it belongs to the demo sandbox (ADR-0006).
- **Fake-pipeline seam for browser tests.** With `DURCHSCHLAG_FAKE_PIPELINE=1`, the cookie `durchschlag-fake-pipeline` (`pass`, `reject`, `down`) replaces the external services AFTER our own checks, so CI needs no services. Two locks, unit-tested: without the variable the cookie is never read and never counts; with `DEPLOY_ENV=production` the variable makes `next.config.ts` throw, so `next build` and `next start` refuse to run. Playwright starts its own server with the variable and never reuses an existing one.
- **Plain-language findings.** KoSIT and Mustang report in the schematron's English. A finding whose rule id core implements (`RULE_IDS`, 93 rules) is shown with a value-free German/English text from `apps/web/lib/review/rule-texts.ts` and keeps its rule id; any other finding keeps the validator's words as a secondary note, "Technische Meldung des Prüfprogramms: …". The registry lives in the app, not in core: core writes its messages inside each check, with the invoice's values, and has no rule-to-text table; a unit test fails when core gains a rule without a text. The category texts are generated from core's `VAT_CATEGORIES` with core's own wording. The line under the stamp no longer repeats the rule id; the status announcement still names it, because the stamp image is not announced.
- **Real services, measured.** `pnpm --filter @durchschlag/web test:services` runs the three unedited demos through the real pipeline (docs/evidence.md).

### State track

- **Driven by the core state machine only.** `lib/track.ts` derives the main line (each state of `INVOICE_STATES` that has a transition to the next one) and the branches (every other state, once per origin) from `TRANSITIONS`; a unit test proves every state and every transition is drawn. The demo moves only through `transition()`: "Prüfen" sends `approve` (or `retry_validation` after `failed`, or `return_to_review` + `approve` after a rejection), then `validation_passed`, `validation_rejected` or `validation_errored`. An edit after a rejection sends `return_to_review`.
- **Two origins of `failed`.** The pure machine cannot tell them apart (ADR-0007), so the track takes the previous state as a second input; the demo always knows it.
- **Motion.** The sheet icon is rendered in the current station and slides there from its last screen position (FLIP with the Web Animations API, `DURATION_MS.slow` × 1.5); with reduced motion it just appears. No layout animation features from Motion are needed.
- **After "GEPRÜFT" the demo locks the draft** and offers "Demo neu starten" (a full page load, back in `in_review`): the core has no way out of `validated` except `finalize`.

### Open items

- **Session 7: a `validated → in_review` transition.** The real product must let a user edit an invoice that is validated but not yet finalized; today the core state machine only allows `finalize` from `validated`. Adding it changes the frozen core API (an addition, not a change) and the database transition function, and needs its own ADR note: an edit must invalidate the validation result.

## Consequences

- Easier: the look is ours and lives in one token file; a direction change does not touch components. Contrast, literal colors, message parity, focus rings, keyboard paths, axe and the font privacy rule are all checked automatically.
- Harder: we maintain 16 components ourselves. Every new text/background pair must be added to `CONTRAST_PAIRS` (the test fails until it is). Every new paper surface must carry `data-surface="sheet"`.
- Must test from now on: `pnpm --filter @durchschlag/web test:e2e` (Playwright + axe) needs a production build; CI runs it after `pnpm build`.
- Phosphor ships all six weights' path data per icon even though we use two; with 15 icons this is a few kB, measured as part of the bundle numbers. Revisit if the icon count grows a lot.
