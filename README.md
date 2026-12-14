# Durchschlag

*Every invoice, with a machine-readable carbon copy.*  
*Ihre Rechnung. Mit Durchschlag für die Maschine.*

> Turns the Word and Excel invoices that small German businesses already write into **legally valid e-invoices** (ZUGFeRD / XRechnung, EN 16931), with AI only where it is needed, a human approving every invoice, and every output checked by the official KoSIT validator.

**Status:** design phase, portfolio project. No real customer data, not a commercial product, not tax advice.

---

## The problem

German B2B companies have had to **receive** e-invoices since 1 January 2025. Companies with more than €800,000 prior-year turnover must **send** them from 1 January 2027, and almost all others from 1 January 2028. ([IHK Schwerin](https://www.ihk.de/schwerin/recht/gesetzliche-aenderungen-2027-was-auf-unternehmen-zukommt-7205372), [IHK Ostthüringen](https://www.ihk.de/gera/recht-und-steuern/fokus-erechnung/uebergangsregelung-6246184))

A 2026 YouGov survey of 502 companies found that **33 % have never sent an e-invoice** and **21 % still write invoices in Word or Excel**. ([Händlerbund / easybill](https://ohn.haendlerbund.de/themen/payment-finance/e-rechnungspflicht-2027-viele-unternehmen-schlafen-noch))

Those businesses do not want a new accounting suite. They want their existing invoice to become compliant.

## How it works

```
Word / Excel / PDF ──► safe intake ──► extraction (rules first, AI only if needed)
                                              │
                         human review ◄───────┘   (side by side, deterministic checks)
                              │
                 deterministic EN 16931 XML ──► ZUGFeRD PDF/A-3 + XRechnung
                              │
                    KoSIT validation ──► finalize (immutable) ──► archive (8 years)
```

## Engineering principles

| # | Principle | Where |
|---|-----------|-------|
| 1 | **AI extracts, code decides.** The model never writes XML, never does math, never supplies the IBAN. | [ai-strategy.md](docs/ai-strategy.md) |
| 2 | **Cheapest correct path first.** Cache, then templates, then a small model, then a larger one only when checks fail. | [ai-strategy.md](docs/ai-strategy.md) |
| 3 | **A human approves every invoice.** Review is mandatory, not optional. | [architecture.md](docs/architecture.md) |
| 4 | **The database enforces the rules.** Tenant isolation (RLS) and immutability (triggers) are not left to application code. | [security.md](docs/security.md) |
| 5 | **Every upload is hostile until proven otherwise.** | [security.md](docs/security.md) |
| 6 | **The official validator is the judge**, in production and in CI. | [architecture.md](docs/architecture.md) |
| 7 | **Data minimisation by design.** EU hosting, retention by law, nothing kept "just in case". | [data-protection.md](docs/data-protection.md) |
| 8 | **Measured, not claimed.** Accuracy, cost per invoice and throughput are numbers in `docs/evidence.md`. | [roadmap.md](docs/roadmap.md) |

## Documentation

- [Architecture](docs/architecture.md): components, invoice state machine, queue, scaling path
- [AI strategy](docs/ai-strategy.md): routing, cost control, evaluation, prompt-injection defence
- [Security](docs/security.md): threat model and controls
- [German legal requirements](docs/compliance-de.md): UStG, GoBD, EN 16931, transition rules
- [Data protection](docs/data-protection.md): GDPR (DSGVO) by design
- [Architecture Decision Records](docs/adr/)
- [Design direction](docs/design.md): "paper with data inside", tokens, signature interactions
- [Agent workflow](docs/agents-workflow.md): how the project is built with Claude Code, Cursor and Codex
- [Public demo](docs/demo.md): free sandbox, sample invoices, "break it yourself" challenges
- [Search visibility](docs/seo.md): Google, AI answers, error-code lexicon
- [Technical decisions](docs/tech-decisions.md): repo layout, e-invoice toolchain, voice, environments, license
- [Prompt plan](docs/prompt-plan.md): the 20 build steps and which agent runs each
- [Roadmap and definition of done](docs/roadmap.md)
- [Security policy](SECURITY.md)

## Planned stack

Next.js · TypeScript · PostgreSQL 17 (own server, Frankfurt) with Row Level Security · Node workers with a Postgres queue · Gotenberg (LibreOffice) · KoSIT validator · n8n (email intake) · Claude API · Docker · GitHub Actions · Cloudflare Tunnel

The server setup reuses a hardened Oracle Cloud VM: no open inbound ports, admin access only over Tailscale, public traffic only through Cloudflare Tunnel, encrypted offsite backups and a timed rebuild drill.

## Disclaimer

This is a portfolio project that demonstrates engineering practice. It is not tax or legal advice. The demo uses fictitious data only.
