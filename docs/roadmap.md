# Roadmap

Each phase ends with evidence in `docs/evidence.md` (numbers, screenshots, test reports), not with "it works on my machine".

## Phase 0: Design (current)

- [x] Problem and legal context
- [x] Architecture, AI strategy, threat model, data protection
- [ ] Data model and ADR for invoice numbering
- [ ] Repository, CI skeleton, issue templates

**Done when:** all docs reviewed, first ADRs accepted.

## Phase 1: Core pipeline (no login)

- Excel/Word upload → extraction → review screen → XML → ZUGFeRD → KoSIT result
- Golden-file and money tests; KoSIT in CI

**Done when:** 10 fixtures pass KoSIT in CI; demo video recorded.

## Phase 2: Multi-tenant product

- Done in session 7.1 ([ADR-0016](adr/0016-sign-in-and-sessions.md)): magic-link sign-in, sessions, tenants, team roles, invitations, master data with an IBAN change log
- Archive, immutability, audit hash chain
- Roadmap, not built: optional two-factor sign-in (TOTP) for owners; a real mail provider with SPF, DKIM and DMARC (session 9)
- Done in session 7.3 ([ADR-0018](adr/0018-lists-exports-duplicates.md)): invoice list, signed-in dashboard, GoBD and accounting CSV exports, duplicate warnings, template list and delete, storage orphan cleanup
- Done in session 7.4 ([ADR-0019](adr/0019-billing-in-test-mode.md)): plans, limits and Stripe subscriptions, test mode only
- Cross-tenant negative tests

**Done when:** security tests green; immutability proven by test.

## Phase 3: AI routing and evaluation

- Template fingerprinting, tiers, budgets, eval suite with adversarial cases

**Done when:** accuracy, tier distribution and cost per invoice published.

## Phase 4: Production readiness

- Queue with leases, kill-a-worker drill, k6 load test, observability dashboard, public demo with one sandbox per visitor (done in session 8.1, [ADR-0006](adr/0006-demo-sandbox-per-visitor.md))

**Done when:** throughput number and recovery drill in `docs/evidence.md`.

## Later items named by session 7.2

- **Partial corrections** (correcting some lines or amounts instead of cancelling the whole invoice): the data model has the reference (BT-25/26); the review needs line-level choices and the document type 384 or a 381 with a partial amount is a legal question first **[VERIFY]**.
- **Tenant deletion procedure** for a company that leaves: export of everything, removal of personal data that is not part of a retained voucher, retention of finalized invoices, artifacts and the audit log until 8 years after the end of the calendar year, then one reviewed removal ([ADR-0017](adr/0017-finalize-artifacts-storno-audit.md)).
- **XRechnung per buyer**: done in session 7.2b (ZUGFeRD default, XRechnung offered or required). A default per customer came with session 7b.1 ([ADR-0020](adr/0020-customers-and-skonto.md)). Session 7b.2 added the "Skonto found on the original" hint for uploaded documents ([ADR-0021](adr/0021-incoming-e-invoices.md)). Session 9 checks the two **[VERIFY]** points of ADR-0020: the start of the Skonto period, and whether a Leitweg-ID makes XRechnung mandatory.
- **Outside copy of the audit head**: shown in the UI now; the export (session 7.3) carries it; a scheduled mail to the owner would make the outside copy automatic.

## Later items named by session 7b.2

- **Receiving by email or Peppol**: today a received invoice is uploaded by hand.
- **PDF/A check of a received ZUGFeRD file and a comparison of its printed page with the XML**: not done; the XML is what counts.

## Session 8.2

- Done: guided tour, onboarding checklist for real companies, logs with a request id, health checks, worker heartbeat, operator page, k6 load test ([ADR-0022](adr/0022-observability.md)).
- **Session 9 or later:** alerts by mail (dead jobs, many live sandboxes, a failing cleanup) and a public status page. Until then the heartbeat service raises the alarm and the operator page shows the rest.

## Session 9

- **Monitoring in production**: set `HEALTH_TOKEN`, `WORKER_HEARTBEAT_URL` and `OPERATOR_EMAILS`; container restarts use `/api/health/live`, the outside monitor `/api/health/ready`; the container chooses its own `--hostname`: the local commands bind to `127.0.0.1`, and without the option Next.js listens on every interface.
- **Demo in production**: real Turnstile keys, `TRUSTED_PROXY`, the privacy notice for Turnstile **[VERIFY]**, and opening uploads for real companies ([ADR-0006](adr/0006-demo-sandbox-per-visitor.md)).
- **PDF attachment parser in its own container**: no network, read-only file system. Today it is a child process with an empty environment and memory and time limits, which is not a sandbox ([ADR-0021](adr/0021-incoming-e-invoices.md)).
- **[VERIFY] MINIMUM and BASIC-WL**: read the BMF letters of 15 Oct 2024 and 15 Oct 2025 and confirm the warning on received files ([compliance-de.md](compliance-de.md), section 1).

## Out of scope: real payments

Billing runs in Stripe's test mode and the code refuses live keys ([ADR-0019](adr/0019-billing-in-test-mode.md)). Taking money would first need: a registered business (Gewerbe), VAT handling for the subscription, invoices for the subscription itself (as e-invoices), terms, withdrawal and price information for customers, a contract with Stripe and the data-protection review of session 9. Technically: a periodic reconciliation with Stripe, reminders for failed payments, and yearly plans.
