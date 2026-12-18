# Technical decisions

Status: accepted 2026-12-14. The e-invoice section was confirmed by prompt 01 ([spike report](spikes/01-einvoice-pipeline.md)). Items marked **[VERIFY]** still need a check before the first public commit.

## Repository layout (pnpm workspaces + Turborepo)

```
apps/
  web/            Next.js (UI, API routes)
  worker/         Node worker (queue consumer, pipeline)
packages/
  core/           Pure domain: money, VAT, rounding, state machine, zod contracts (no I/O)
  einvoice/       Typed invoice → EN 16931 XML (CII), golden-file tests
  ai/             Extraction tiers, prompts (versioned), schemas, budgets
  db/             PostgreSQL 17: SQL migrations, roles, RLS policies, withTenant() (ADR-0008)
  ui/             Design tokens and components
services/
  java-tools/     Docker image: KoSIT validator (daemon) + Mustang validation wrapper (ADR-0009)
infra/            compose files, server config
eval/             AI evaluation fixtures and expected results
docs/
```

Rule: `packages/core` has no dependencies on the database, the network or the framework, so it can be tested in milliseconds and reused anywhere.

## Repository tooling

| Area | Decision | Why |
|------|----------|-----|
| Package manager | pnpm 11.29.0 through Corepack (`packageManager` field) | Strict dependency isolation and fast workspaces; Corepack gives everyone, and CI, the same version. pnpm 12 is not used yet because Corepack 0.34 cannot run its `bin/pnpm.mjs` layout |
| Task runner | Turborepo 2.x: `lint`, `typecheck`, `test`, `build` | Runs tasks in dependency order and caches results |
| TypeScript | 6.0.3, strict plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax` | `typescript-eslint` supports `<6.1.0` only, so 7.x would turn off typed linting. Spike 01 used 7.0.2 |
| Lint, format, test | ESLint 10 flat config (typed, `strictTypeChecked`), Prettier, Vitest | One shared config at the root for every package |
| Supply chain | Exact pins; `minimumReleaseAge: 20160` in `pnpm-workspace.yaml`; Dependabot `cooldown.default-days: 14`; actions pinned to commit SHAs | A brand-new release is the most likely to be malicious or broken; waiting 14 days costs little |
| Spike isolation | `spikes/` is not in the workspace, lint or CI | It is evidence of what was measured and must not change |

## Database

Plain PostgreSQL 17 on our own server, provider-agnostic; no hosted database. Only server code reaches it, through `packages/db`. Tenant isolation is Row Level Security, enabled and forced, with a runtime role that cannot bypass it; the tenant and user context is set per transaction. Migrations are plain numbered SQL files with a checksum ledger. Details and reasons: [ADR-0008](adr/0008-database-access-model.md). Sign-in is our own magic-link implementation on the same database, no auth library ([ADR-0016](adr/0016-sign-in-and-sessions.md)).

## E-invoice generation

Confirmed by [spike 01](spikes/01-einvoice-pipeline.md) (2026-12-14, overall **GO**). Every number below was measured on one amd64 laptop under WSL2 with one fixture.

| Step | Tool | Result |
|------|------|--------|
| Typed invoice → XML (CII) | `@e-invoice-eu/core` 3.4.4 (WTFPL) | **Keep.** EN 16931 and XRechnung CII both accepted by KoSIT with 0 findings; about 160 ms |
| Human-readable PDF + embed XML (ZUGFeRD / Factur-X) | HTML → Gotenberg 9.11.0, Chromium route with the `remediate` stage, profile `Factur-X`, level `EN 16931` | **Decided in [ADR-0009](adr/0009-hybrid-pdf-generation.md).** One call, PDF/A-3b, median 414 ms; accepted by KoSIT, the Mustang wrapper and standalone veraPDF. Mustang `combine` (route B) was also valid but about 5 times slower and needs a second write path. Gotenberg checks only that the XML is CII, not the business rules, so KoSIT must accept the XML first. Gotenberg 9 converts to PDF/A in the `remediate` stage, not inside Chromium. (Spike 01 measured 9.13.1, too new for production on 2026-12-14) |
| Validation | KoSIT validator 1.6.3 in daemon mode (`-D`) + XRechnung configuration v2026-08-31 | **Keep.** 57 ms median per validation against 8.8 s for a one-shot CLI call (about 145 times faster) |
| Second validator | Mustang 2.26.0 behind a small HTTP wrapper (one warm JVM, `services/java-tools`) | **Keep.** Checks PDF/A (veraPDF inside), metadata and arithmetic in addition to the XML rules. Warm median 200 ms against about 5 s per CLI call (new JVM). Validator only, it never writes PDFs (ADR-0009) |

Findings that became rules:

- **`CustomizationID` is set from the target format, never copied from input.** The library copies it through, so an "XRechnung" request with an EN 16931 ID was validated against the plain EN 16931 scenario and accepted: the XRechnung rules never ran. Every format needs a test that asserts its GuidelineID.
- **The library does not check arithmetic.** A wrong grand total was serialized without error. Totals come from `packages/core` (integer cents), and the validator is the release condition: the broken invoice was rejected with `BR-CO-15` by KoSIT and Mustang.
- **PDF/A-3u versus 3b.** Mustang `combine` rewrites a PDF/A-3b input as PDF/A-3u (veraPDF reports it compliant as 3u); the library's and Gotenberg's Factur-X outputs stay 3b. Settled by ADR-0009: we use Gotenberg's Factur-X output, so our PDFs are 3b and the question no longer arises.
- **The KoSIT daemon, the Mustang wrapper and Gotenberg have no authentication.** They stay on the internal network and are never published beyond `127.0.0.1` ([security.md](security.md), T12).
- **Release order** (ADR-0009): KoSIT accepts the XML, then Gotenberg embeds it (residual `0`), then the Mustang wrapper accepts the PDF. Implemented as `buildEInvoice` in `packages/einvoice` (prompt 07); XRechnung is XML only and stops after KoSIT.
- **Validator reports are parsed without DTDs** (`saxes`, any `<!DOCTYPE` refused), proven against XXE and billion-laughs payloads (ADR-0009).
- **Storno = 381 with positive amounts and a BT-25 reference** (ADR-0007). KoSIT accepts negative variants too, so the rule is ours (`DS-381-SIGN`, `DS-381-REF`).

Fallback for the XML step if it ever fails: our own typed CII builder in `packages/einvoice`, verified by the same golden files. It is not needed now.

## Review screen rendering

- Every upload is converted to PDF (Gotenberg) and shown with PDF.js. One renderer for Word, Excel and PDF.
- The PDF.js text layer gives positions of text runs; extracted values are matched to positions, which powers the red-pen marks, the marker highlights and the X-ray mapping.

## Language and voice

- German is the default, English available via a toggle (next-intl). All copy lives in message files, never in components.
- Voice: "Sie", short sentences, no exclamation marks, no jokes in errors. Every error says what happened and how to fix it.
- No UI text is generated by AI at runtime.

## AI in the product

- No chatbot, no persona. The model returns JSON only; anything else is rejected.
- The model name never appears in the UI. Extracted fields are labelled "KI-gestützt erkannt · bitte prüfen" (EU AI Act transparency).
- Prompts live in `packages/ai/prompts/<name>/v<N>.md`; a new version is merged only with an eval report.
- If the AI provider is down or the budget is used up, the product switches to manual entry.

## Environments and releases

- `local`: Docker Compose, seeded data. `prod`: the public demo on the hardened server.
- Conventional Commits; release-please creates the changelog and versions.
- Every pull request: lint, typecheck, unit tests, golden files, KoSIT validation, security tests.

## License

AGPL-3.0-only (`LICENSE`, added in prompt 02): the code is open and reviewable, but anyone running a modified version as a service must publish their changes.

Checked on 2026-12-14, before adding the license:

- `@e-invoice-eu/core` 3.4.4 is licensed **WTFPL v2**. The `LICENSE` file at the repository tag `@e-invoice-eu/core@3.4.4` and the npm metadata agree. GitHub's API reports `NOASSERTION` only because it does not recognise the text. WTFPL grants every use, modification and redistribution without conditions, so nothing in it conflicts with AGPL-3.0.
- Its direct dependencies are MIT (`ajv`, `tmp-promise`, `xmlbuilder2`, `jsonpath-plus`, `@cantoo/pdf-lib`), 0BSD (`tslib`), Apache-2.0 (`@e965/xlsx`) and WTFPL (`@esgettext/runtime`). Apache-2.0 code may be included in an AGPL-3.0 work. Mustang (Apache-2.0) and the KoSIT validator (Apache-2.0) run as separate processes.
- Not checked: transitive dependencies beyond these, and any formal legal review. This is an engineering check, not legal advice.
