# Prompt plan

21 prompts. Each prompt = one branch = one pull request. Status is tracked here.

Lanes: **CC** = Claude Code, **CU** = Cursor, **CX** = Codex. "After" lists the prompts that must be merged first.

| # | Prompt | Tool | After | Status |
|---|--------|------|-------|--------|
| 01 | Spike: JSON → XML → PDF/A-3 → Mustang → KoSIT, end to end; go/no-go recorded in evidence | CC | – | done (GO, [report](spikes/01-einvoice-pipeline.md)) |
| 02 | Repo foundation: monorepo, AGENTS.md as single rules source, CI skeleton, license, Conventional Commits | CC | 01 | done |
| 03 | `packages/core`: money, VAT, rounding, state machine, zod contracts, property tests (**contracts freeze**) | CX | 02 | in progress |
| 04 | `packages/db`: schema, RLS, immutability triggers, invoice numbering | CC | 03 + **Mahmud: ADR-0005** | planned |
| 05 | `packages/ui`: design tokens, fonts, base components, style-guide page | CU | 02 | planned |
| 06 | `services/java-tools`: KoSIT daemon + Mustang in one image, HTTP wrapper | CC | 01 | planned |
| 07 | `packages/einvoice`: typed invoice → XML, golden files, KoSIT check in CI | CX | 03, 06 | planned |
| 08 | Safe intake + queue + worker: upload limits, magic bytes, isolated Gotenberg, SKIP LOCKED, leases, idempotency | CC | 04 | planned |
| 09 | `packages/ai`: tiered routing, schema output, budgets, prompt versions, injection defence | CC | 03, 08 | planned |
| 10 | Eval suite: 20 fixtures, expected JSON, accuracy and tier metrics in CI | CX | 09 | planned |
| 11 | Review screen: PDF.js, side by side, red pen, marker, keyboard | CU | 05, 08 | planned |
| 12 | Signature interactions: X-ray slider, validation stamp, track | CU | 11 | planned |
| 13 | Auth, tenants, roles, master-data onboarding | CC | 04 | planned |
| 14 | Finalize, Storno, archive, audit hash chain, export | CC | 07, 13 | in progress (7.2: finalize, artifacts, Storno, archive, audit chain done; export is 7.3) |
| 15 | Demo sandbox: anonymous tenant, seed, challenges, caps, cleanup | CC | 14 + **Mahmud: abuse answer** | in progress (8.1: sandbox, seed, limits, cleanup; challenges and tour later) |
| 16 | Security tests: cross-tenant, upload attacks, immutability | CX | 14 | planned |
| 17 | Observability, k6 load test, kill-the-worker drill | CC | 15 | planned |
| 18 | Landing page, i18n, Impressum/Datenschutz, SEO foundation (SSR, metadata, sitemap, robots, JSON-LD, OG, Lighthouse budget) | CU | 12 | planned |
| 19 | Content: Fehlercode-Lexikon (KoSIT rules in plain German) + Pflicht-Check tool + ZUGFeRD/XRechnung explainer | CX + architect review | 18 | planned |
| 20 | Deploy to the hardened server; Search Console + Bing Webmaster setup (owner) | CC | 16, 17, 19 | planned |
| 21 | Final cross-review, evidence in README, case study, write-up and video script | CX + architect | 20 | planned |

Parallel lanes after the contracts freeze (03): CU works on 05/11/12/18, CX on 07/10/16, CC on the backend path.
