# Data protection (GDPR / DSGVO by design)

> Engineering design, not legal advice. The public demo processes **fictitious data only**.

## Data inventory

| Data | Personal data? | Purpose | Storage | Retention |
|------|----------------|---------|---------|-----------|
| User account (email, role) | Yes | Login, access control | Supabase (Frankfurt) | Until account deletion |
| Seller master data | Partly (sole traders) | Generating invoices | Postgres (EU) | Account lifetime |
| Buyer data on invoices | Partly | Invoice content | Postgres + storage (EU) | 8 years (tax law) |
| Original upload | Partly | Extraction, evidence | Storage (EU) | Deleted after finalization, or kept if tax-relevant **[decision: ADR]** |
| Logs | Pseudonymous (ids only) | Operations, security | Server | 14 days |
| Content sent to the AI model | Partly | Extraction | Not stored by us beyond the request: the text of the visible document with IBANs, BICs and card-like numbers replaced by a marker (hidden text and seller master data are never sent) | Per provider terms (no training on API data) **[VERIFY]** |
| AI call record (`ai_calls`) | No (ids, hashes, counts) | Cost control, reuse after a crash, audit | Postgres (EU), append-only: model, prompt version, hash of the redacted input, token counts, cost, outcome code; the validated result only for an accepted call; **no document text, prompt or raw answer** | Like the extraction it belongs to **[decision: ADR]** |

## Principles applied (Art. 5, 25, 32 GDPR)

- **Data minimisation:** only the visible text of an invoice goes to the model, and only when the rules could not finish. Payment details are redacted first and a count is kept, never the value; master data stays in the database ([ADR-0015](adr/0015-ai-tiers.md)). With no key or without `AI_ENABLED=1` nothing leaves the server.
- **Purpose limitation:** invoice data is used only to create and archive that invoice. No analytics on content.
- **Storage limitation:** automatic deletion jobs; the legal retention period is the only reason for long storage.
- **Integrity and confidentiality (Art. 32):** encryption in transit (TLS) and at rest, RLS isolation, encrypted backups, least-privilege roles, audit log.
- **Privacy by default (Art. 25):** no tracking, no third-party scripts, no non-essential cookies.

## Data subject rights

- Export (Art. 15, 20): download all tenant data as JSON + XML + PDF.
- Deletion (Art. 17): account data deleted on request. Invoices under statutory retention are **blocked (restricted), not deleted**, until the period ends (Art. 17 Abs. 3 b GDPR).

## Processors

| Processor | Role | Location | Contract |
|-----------|------|----------|----------|
| Supabase | Auth, storage (provider decided in session 7) | EU (Frankfurt) | DPA (Art. 28) |
| Oracle Cloud | Database (PostgreSQL 17, own server, [ADR-0008](adr/0008-database-access-model.md)), workers, converter, validator | EU (Frankfurt) | DPA |
| Anthropic | AI extraction | **[VERIFY]** region and transfer basis | DPA |
| Cloudflare | Tunnel, WAF | Global edge | DPA |

If the product ever served real customers, each customer would need a data processing agreement (Auftragsverarbeitungsvertrag) with the operator, and a record of processing activities (Art. 30) would be kept.

## Security incidents

A runbook entry for a data breach: contain, assess, and report to the supervisory authority within 72 hours where required (Art. 33). For Bavaria this is the BayLDA (private sector).
