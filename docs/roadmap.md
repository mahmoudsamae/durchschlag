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
- Settings (session 7): list and delete the tenant's learned templates (ADR-0014). Until then a template can only be replaced, by confirming the same layout again
- Cross-tenant negative tests

**Done when:** security tests green; immutability proven by test.

## Phase 3: AI routing and evaluation

- Template fingerprinting, tiers, budgets, eval suite with adversarial cases

**Done when:** accuracy, tier distribution and cost per invoice published.

## Phase 4: Production readiness

- Queue with leases, kill-a-worker drill, k6 load test, observability dashboard, public demo with nightly reset

**Done when:** throughput number and recovery drill in `docs/evidence.md`.
