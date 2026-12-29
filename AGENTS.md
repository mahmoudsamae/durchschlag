# AGENTS.md

The single source of rules for every AI coding agent on this repository (Claude Code, Cursor, Codex). `CLAUDE.md` and `.cursor/rules/project.mdc` only point here. If a rule changes, change it here and nowhere else.

## Project

- Durchschlag turns the Word and Excel invoices that small German businesses already write into legally valid e-invoices: XRechnung (XML) and ZUGFeRD (PDF/A-3 with embedded XML), EN 16931.
- Flow: safe intake, extraction (rules first, AI only if needed), mandatory human review, deterministic XML, official KoSIT validation, immutable finalize and archive.
- **AI extracts, code decides** ([ADR-0001](docs/adr/0001-ai-extracts-code-decides.md)). The model never writes XML, never does math, never supplies an IBAN.
- Portfolio project: fictitious data only, not a commercial product, not tax advice.
- Background: `README.md`, `docs/tech-decisions.md`, `docs/architecture.md`, `docs/security.md`. The build plan is `docs/prompt-plan.md`.

## Repo map

| Path                  | Purpose                                                                                                                                                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web`            | Next.js (App Router): UI and API routes. Every API route goes through `withRequest`, no `console.*` (ADR-0022). `load/`: k6 load test on a throwaway local installation, never against a server                                                                                      |
| `apps/worker`         | Node worker: queue consumer, invoice pipeline                                                                                                                                                                                                                                        |
| `packages/core`       | Pure domain: money (integer cents), VAT, totals, pre-validation checks, state machine, zod contracts, the allow list of the logs (ADR-0022). No I/O; `zod` is its only runtime dependency (ADR-0007). Public API frozen: add, never change                                           |
| `packages/einvoice`   | Typed invoice to EN 16931 / XRechnung CII XML, golden files; reads received CII and UBL (ADR-0021)                                                                                                                                                                                   |
| `packages/ai`         | Extraction tiers (deterministic rules and templates since session 6, ADR-0014), later prompts, schemas, budgets. Pure: no I/O                                                                                                                                                        |
| `packages/ooxml`      | The one reader for untrusted DOCX/XLSX (upload check and text extraction). `@durchschlag/ooxml/testing`: deterministic fixture writers                                                                                                                                               |
| `packages/db`         | PostgreSQL 17, server side only: numbered SQL migrations, roles, RLS (enabled and forced), `withTenant()`, numbering and finalize, number ranges, the append-only archive and audit chain (ADR-0017). No pool is exported (ADR-0008). Tests need a running database (see its README) |
| `packages/billing`    | The only code that talks to Stripe, **test mode only**: key check, webhook verification, gateway, retries, setup script (ADR-0019). `@durchschlag/billing/testing`: a Stripe in memory. CI never calls Stripe                                                                        |
| `packages/storage`    | The one place that knows where files live: storage keys (upload, PDF rendition, final artifacts) and the write-once local store, shared by `apps/web` and `apps/worker` (ADR-0013, ADR-0017)                                                                                         |
| `packages/ui`         | Design tokens and components                                                                                                                                                                                                                                                         |
| `services/java-tools` | One image, two containers: KoSIT validator daemon (8081) and the Mustang validation wrapper (8082, Java, plain `javac`). Mustang only validates; PDFs come from Gotenberg (ADR-0009). Test fixtures and the route benchmark live here                                                |
| `compose.yaml`        | Local stack: includes `packages/db`, adds Gotenberg, KoSIT, Mustang, and Mailpit (profile `dev`, catches sign-in mail). Ports on `127.0.0.1` only, memory limits for the 4 GB server                                                                                                 |
| `eval/`               | Workspace package `@durchschlag/eval`: generated extraction fixtures, expected results, runner and CI baseline (`eval:check`). Never lower `baseline.json` to pass                                                                                                                   |
| `docs/`               | Architecture, security, compliance, ADRs, spike reports, evidence                                                                                                                                                                                                                    |
| `spikes/`             | Historical evidence. **Read-only**, outside the workspace, lint and CI                                                                                                                                                                                                               |

## Commands

Node 24 (`.nvmrc`). pnpm comes through Corepack from the `packageManager` field; run `corepack enable` once (needs admin on Windows). Never install pnpm globally.

```sh
pnpm install --frozen-lockfile   # install exactly what the lockfile says
pnpm lint                        # ESLint (typed) in every package, then Prettier --check
pnpm typecheck                   # tsc --noEmit in every package
pnpm test                        # Vitest in every package
pnpm build                       # tsc / next build, in dependency order (Turborepo)
pnpm format                      # Prettier --write

pnpm --filter @durchschlag/core test   # one package

pnpm --filter @durchschlag/web exec playwright install chromium   # once per machine
pnpm --filter @durchschlag/web test:e2e  # Playwright + axe on /styleguide, needs `pnpm build` first
UPDATE_SCREENSHOTS=1 pnpm --filter @durchschlag/web test:e2e  # also refreshes docs/screenshots/
```

Docker Engine runs inside WSL2, not Docker Desktop: always `wsl docker ...` and `wsl docker compose ...`. From Git Bash set `MSYS_NO_PATHCONV=1` so container paths are not rewritten.

```sh
wsl docker compose --profile dev up -d --build --wait   # whole local stack from the repo root (needs the root .env)
wsl docker compose up -d --build --wait kosit mustang   # validation services only
pnpm --filter @durchschlag/db db:seed:demo               # developer data for the list measurements; no route reaches it. The public demo makes its own sandboxes (ADR-0006)
node services/java-tools/bench/compare-routes.mjs       # route benchmark (ADR-0009), needs the stack
pnpm --filter @durchschlag/web dev                     # `next dev` on 127.0.0.1:3001 only (`start`: `next start`, the same); sign-in mail in Mailpit on 127.0.0.1:8025; TRUSTED_PROXY is empty in development (no client address, ADR-0016)
pnpm --filter @durchschlag/worker start                  # needs `pnpm build`; runs the jobs and sends the sign-in mail (EMAIL_SENDER=mailpit, APP_BASE_URL, WORKER_DATABASE_URL)
node apps/web/load/run.mjs <k6 binary>                  # load test, needs `pnpm build` and the stack; k6 is not a dependency
# The web and worker commands load the root .env themselves; a variable already set in the shell wins over the file.
```

KoSIT, the Mustang wrapper and Gotenberg have no authentication: never publish them beyond `127.0.0.1`. Gotenberg sits on the internal network only (no egress, ADR-0013); the `dev` profile adds `gotenberg-port`, the relay that publishes it on `127.0.0.1:3000` for the host-side web app, worker and services tests. Without `--profile dev` nothing on the host reaches Gotenberg.

All five commands must pass before a pull request is opened. CI runs the same ones.

## Rules

1. **No secrets, no real data.** Never commit keys, tokens or `.env` files (only `.env.example`). Never log or print secrets. Use fictitious people, companies, VAT IDs and IBANs only.
2. **Push policy: agents push branches, humans merge.** Agents MAY push feature branches and open pull requests. Agents must NEVER push to `main`, force push, merge pull requests, rebase shared branches, or delete branches or files outside the allowed list. The human merges after review. Any other destructive command (`reset --hard`, `clean`, `branch -D`, dropping data) needs explicit human confirmation first, as a separate step; check the target before deleting. `main` is protected on GitHub (PR, CI and PR-title checks required, no force push, no deletion); that is the real backstop. `.claude/settings.json` additionally denies the risky commands locally to prevent accidents, but command-text rules are not a security boundary.
3. **One prompt = one branch = one pull request.** Touch only the files the prompt allows.
4. **Conventional Commits** for commits **and** pull request titles. Squash merge uses the PR title, so a bad title becomes a bad history. CI rejects non-conforming titles.
5. **Pin exact versions** (no `^`, `~`, `latest`) for npm packages, Docker images, jars and GitHub Actions (full commit SHA plus a version comment). Production dependencies and images must be at least 14 days old; anything newer needs a written reason in the PR. pnpm enforces this at install time (`minimumReleaseAge` in `pnpm-workspace.yaml`); do not weaken it to make an install pass.
6. **Money is integer cents.** Never floating point for amounts. Convert to decimal strings in exactly one place per output format.
7. **AI extracts, code decides.** Validate every LLM output against a schema before use. Never weaken a validator, loosen a rule or skip a check to make something pass; report the failure instead.
8. **The e-invoice `CustomizationID` is set from the target format, never copied from input.** The XML library copies it through silently, which turned an XRechnung request into a plain EN 16931 document that passed (spike 01, risk R1). Every generated format needs a test that asserts its GuidelineID.
9. **Automation safety.** Verify webhook signatures before anything else. Every side effect (email, payment, invoice, DB write from an event) is idempotent. Retry external API calls on 429 and 5xx with exponential backoff.
10. **Evidence over claims.** Do not say something works without the command you ran and its output. Measured numbers go to `docs/evidence.md`.
    - If a prompt or input looks truncated or incomplete, stop and say so before starting; never fill the gap by guessing.
11. **Keep docs true.** When a decision changes, update `docs/` and the ADR in the same pull request.
12. **Never modify `spikes/`.** It is the record of what was measured.

## Toolchain notes

- TypeScript is pinned to 6.0.x because `typescript-eslint` supports `<6.1.0` only. Move to 7 when it does. Spike 01 itself used 7.0.2.
- pnpm is pinned to 11.x because Corepack 0.34 cannot run pnpm 12 (its `bin/pnpm.mjs` layout). Move when Corepack supports it.
- Skeleton packages contain a placeholder export and one trivial test. They hold no product logic yet.
