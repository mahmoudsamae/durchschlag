# Data protection (GDPR / DSGVO by design)

> Engineering design, not legal advice. The public demo processes **fictitious data only**.

## Data inventory

| Data | Personal data? | Purpose | Storage | Retention |
|------|----------------|---------|---------|-----------|
| User account (email address) and memberships (company, role, advisor end date) | Yes | Sign-in, access control | Postgres (`users`, `memberships`), own server, EU | Until account deletion |
| Login links and invitations | Yes (address) | Sign-in, invitations | Postgres (`login_tokens`, `invites`): only the sha256 of the token, the address it was sent to; the raw token exists only in the mail | A login link 24 h after it expires; an accepted or expired invitation 30 days |
| Sessions | Pseudonymous | Keep a person signed in | Postgres (`sessions`): sha256 of the session id, user, company, times; **no IP address, no browser string** | Until the absolute lifetime (12 h) or idle time (2 h) ends; removed by the worker's housekeeping |
| Rate-limit counters | Pseudonymous | Stop floods of link requests | Postgres (`rate_limits`): a **keyed hash (HMAC)** of the address or of the client address and a count, per 15-minute window; the plain IP is never stored or logged | 24 h |
| Demo sandbox | Only if a visitor types or uploads some, against the notice | Trying the product with fictitious data | Postgres and storage of an ordinary tenant, marked in `demo_sandboxes`; a technical user without an email address of the visitor | 24 h, or earlier on "Neu starten" or sign-out; rows, files and audit entries are deleted about 5 minutes later |
| Demo starts per client address | Pseudonymous | At most 3 sandboxes per hour | Postgres (`rate_limits`): a **keyed hash (HMAC)** of the address and a count | Until the one-hour window ends, plus up to 10 minutes |
| Used Turnstile tokens | No (sha256 of a random token) | A token starts one sandbox | Postgres (`demo_tokens`) | 1 h, plus up to 10 minutes |
| Mail outbox | Yes (address) | Send sign-in links and invitations | Postgres (`email_outbox`): the address and a state, no token | 24 h after it was created, sent or not |
| Log of IBAN and BIC changes | Partly (sole traders) | Detect payment-detail fraud | Postgres (`master_data_audit`): who, when, old and new value **masked except the last 4 characters** | With the company |
| Plan and subscription | No (ids, status, dates) | Limits of the plan | Postgres (`billing_customers`, `subscriptions`, `stripe_events`): Stripe ids, status, period end; **no card data, no payload of an event** | With the company |
| Seller master data | Partly (sole traders) | Generating invoices | Postgres (EU) | Account lifetime |
| Customer register: name, address, VAT ID, email, reference, payment defaults | Partly (sole traders, contact addresses) | Fill invoices without retyping | Postgres (EU), isolated per company; the audit log records only ids and changed field names | With the company; archived, not deleted, while invoices refer to it |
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
- **Privacy by default (Art. 25):** no tracking, no non-essential cookies. One third-party script: Cloudflare Turnstile on the demo start, loaded only after the click on "Demo starten".

## Data subject rights

- Export (Art. 15, 20): download all tenant data as JSON + XML + PDF.
- Deletion (Art. 17): account data deleted on request. Invoices under statutory retention are **blocked (restricted), not deleted**, until the period ends (Art. 17 Abs. 3 b GDPR).

## Processors

| Processor | Role | Location | Contract |
|-----------|------|----------|----------|
| Mail provider | Delivers sign-in links and invitations | Decided with the deployment (session 9); development uses Mailpit on `127.0.0.1` and delivers nothing | DPA (Art. 28) |
| Oracle Cloud | Database (PostgreSQL 17, own server, [ADR-0008](adr/0008-database-access-model.md)), workers, converter, validator | EU (Frankfurt) | DPA |
| Anthropic | AI extraction | **[VERIFY]** region and transfer basis | DPA |
| Cloudflare | Tunnel, WAF | Global edge | DPA |
| Cloudflare Turnstile | Bot check of the demo start. Receives what the visitor's browser sends to it (IP address, browser signals) after the click; our server then sends the token and the client address (`remoteip`), so Cloudflare can compare them | **[VERIFY in session 9]** region, transfer basis and wording of the privacy notice | DPA **[VERIFY in session 9]** |
| Stripe | Subscriptions, **test mode only** ([ADR-0019](adr/0019-billing-in-test-mode.md)). Receives the email address of the owner who opens Checkout and the tenant id; what is typed into Stripe's own pages goes to Stripe directly | **[VERIFY in session 9]** contracting entity, region and transfer basis | DPA **[VERIFY in session 9]** |

If the product ever served real customers, each customer would need a data processing agreement (Auftragsverarbeitungsvertrag) with the operator, and a record of processing activities (Art. 30) would be kept.

## Security incidents

A runbook entry for a data breach: contain, assess, and report to the supervisory authority within 72 hours where required (Art. 33). For Bavaria this is the BayLDA (private sector).
