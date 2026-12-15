# @durchschlag/web

Next.js app (App Router): the UI and API routes. So far: the root layout (fonts, i18n, theme, providers) and the style guide at `/styleguide` (noindex). Review screen and signature interactions come with prompts 11 and 12, landing pages with 18.

- **Text:** next-intl, messages in `messages/de.json` (default) and `messages/en.json`. Locale and theme are cookies set by server actions (ADR-0010).
- **Fonts:** `app/fonts.ts`, self-hosted by `next/font` at build time; no request to Google.
- **Tests:** `pnpm test` (Vitest: preferences, message parity) and `pnpm test:e2e` (Playwright + axe; needs `pnpm build` and `playwright install chromium`). `UPDATE_SCREENSHOTS=1` refreshes `docs/screenshots/`.
- **Bundle:** `node scripts/measure-first-load.mjs` with `next start` running on port 3100 (results in `docs/evidence.md`).

**Must NOT contain:** business or domain rules (they live in `packages/core`), direct database access with the service-role key, secrets in client code, or UI copy outside the message files.
