# Architecture

## Components

```
Browser ──► Next.js app (UI + API routes, stateless)
               │
               ▼
        PostgreSQL 17 (RLS) via packages/db · file storage   ← all state lives here
        (server code only; the browser never talks to the database. Auth provider: session 7)
               │  jobs table (queue)
               ▼
   Oracle VM (Frankfurt), reached only through Cloudflare Tunnel / Tailscale
     • worker (Node): pulls jobs, runs the pipeline
     • Gotenberg (LibreOffice): DOCX/XLSX → PDF/A, isolated, no egress
     • KoSIT validator: long-running daemon (`-D` mode), not a CLI per request
     • n8n: inbound email → creates jobs
               │
               ▼
        Claude API: extraction only (see ai-strategy.md)
```

## Accounts, sessions and tenants

Magic-link sign-in with our own small implementation, no auth library ([ADR-0016](adr/0016-sign-in-and-sessions.md)).

```
browser --POST /login--> web --auth.request_login--> email_outbox (one row, same work for every address)
                                                          |
                              worker claims the row, makes the token, stores sha256, mails the link (Mailpit in development)
                                                          |
browser <--link-- mailbox      GET /login/confirm shows a button; POST signs in: auth.sign_in -> session (cookie __Host-...)
```

- The web app's database role has no privilege on `users`, `login_tokens`, `sessions`, `rate_limits` or `email_outbox`; it calls narrow `SECURITY DEFINER` functions of schema `auth`. The worker role can only claim and send mail.
- Every page, server action and route handler of a real company resolves the user and the membership on the server from the session cookie (`apps/web/lib/auth/context.ts`); the tenant is the session's, a tenant id from a request is only a choice checked against the memberships.
- The client address for the rate limits comes only from the one header of our proxy named in `TRUSTED_PROXY`; in production the server refuses to start without it (`instrumentation.ts`). Next.js runs as `next dev` / `next start`, so the Docker image can use standalone output.
- Seller identity and payment details come from `tenant_master_data` (owner writes, every role reads). A visitor of the demo gets a company of their own with a session of kind `demo`; it is an ordinary tenant with limits, deleted after 24 hours ([ADR-0006](adr/0006-demo-sandbox-per-visitor.md)).

## Customers and payment terms

The customer register (`customers`, RLS as every tenant table) is where buyer data can come from instead of the document: the review compares, the person chooses, and `invoices.draft.buyer` keeps the buyer as used. Payment terms and Skonto of an invoice travel in the draft; `packages/einvoice` builds BT-20 from them in one place. See [ADR-0020](adr/0020-customers-and-skonto.md).

## Incoming invoices

```
POST /api/incoming/uploads  size, magic bytes, encryption -> original write-once -> job receive
job receive                 PDF: attachment child process -> safe XML parse -> read -> recompute -> checks -> incoming_invoices
job incoming_validate       KoSIT on the received bytes -> verdict, findings, raw report
```

A separate area with its own tables: no numbering, no finalize, no Storno. The viewer at `/incoming` shows the readable invoice beside the XML, the verdict and the warnings. See [ADR-0021](adr/0021-incoming-e-invoices.md).

## Invoice state machine

```
uploaded → extracting → extracted → in_review → reviewed → validated → finalized → sent
                │                                   │
                └──────► failed (retryable) ◄───────┘ validation_failed → back to in_review
finalized ──► (only) cancelled by a Stornorechnung, never edited
```

- The database enforces the transitions of the core state machine (`packages/core` `TRANSITIONS`): a trigger on `invoices` rejects every other status change. `failed` records where it failed, and a retry may only return there; `cancelled` requires a reference to a finalized cancellation document (381). Illegal transitions raise an error.
- An uploaded invoice has no draft until it is reviewed: `draft` may be NULL up to `in_review` (CHECK), and approving without a draft fails.
- `finalized` is the point of no return. It is reached only through `app.finalize_invoice`, which assigns the invoice number in the same transaction ([ADR-0005](adr/0005-invoice-number-at-finalize.md)); from then on the content is read-only (trigger) and the row cannot be deleted. XML and PDF are generated after the commit by the `render_artifacts` job (`artifacts_status`), from the seller snapshot that `app.finalize_invoice` copied into the invoice, then hashed and stored write-once in `invoice_artifacts`. Between review and finalize the `validate` job builds the confirmed draft for both formats and moves `reviewed` to `validated` or `validation_failed`. A Storno is a new 381 draft (`app.create_correction`) that cancels the original when it is finalized. Every step above writes to the hash-chained audit log by trigger. See [ADR-0017](adr/0017-finalize-artifacts-storno-audit.md).

## Asynchronous pipeline

- Upload (`POST /api/invoices/uploads`) checks the file by content, stores it write-once under `<tenant>/<sha256>`, registers the document and enqueues job `convert` in one transaction, and returns `202 Accepted` with `documentId` and `jobId`. The upload screen polls `GET /api/invoices/uploads/<documentId>` every second for the steps Hochgeladen → Geprüft → Umgewandelt → Bereit zur Prüfung ([ADR-0013](adr/0013-safe-intake.md)).
- Job `convert`: DOCX/XLSX → PDF in Gotenberg (LibreOffice, no egress), PDF passes through; page count and encryption are read by Gotenberg; then the invoice is created, moved `uploaded → extracting`, and job `extract` is enqueued in the same transaction (`app.enqueue_extract()`, the only job the worker may create). Files are served only through 5-minute signed URLs bound to tenant and document.
- Job `extract` ([ADR-0014](adr/0014-deterministic-extraction.md)): the stored original is read into a text model (DOCX/XLSX through `packages/ooxml`, PDF text in a child process with an empty environment), then cache → template → rules; the result, its provenance, timings and the text model are appended to `extractions`, and the invoice moves `extracting → extracted → in_review`. A document nothing could be read from still reaches review, empty, with its code. The printed invoice number is stored on `invoices.printed_number` for duplicate warnings only; it never becomes BT-1 ([ADR-0018](adr/0018-lists-exports-duplicates.md)).
- Job `export` ([ADR-0018](adr/0018-lists-exports-duplicates.md)): builds a GoBD ZIP or an accounting CSV for one tenant. Payload `{ exportId }`. Advisors may request it through `app.request_export`.
- Postgres is the queue: `SELECT … FOR UPDATE SKIP LOCKED` inside `app.claim_jobs`. Jobs of real companies come before jobs of demo sandboxes. No Redis is needed at this scale. Details and the access model: [ADR-0012](adr/0012-job-queue.md).
- Each job has a **lease**. The worker renews it while the job runs. If a worker dies, the lease expires and another worker picks the job up; the old holder is fenced out by `(job, worker, attempt)`, so a late result is discarded. A worker that cannot renew stops its own handler.
- **Idempotency:** `UNIQUE (tenant_id, sha256)` on `documents` makes a duplicate upload the same document; `UNIQUE (tenant_id, type, dedupe_key)` on `jobs` makes enqueueing idempotent. Delivery is at least once, so each side effect (email sent) is recorded once and handlers are idempotent.
- Retries use exponential backoff with equal jitter (`min(base · 2^(attempt−1), 1 h) · [0.5, 1)`). After `max_attempts` the job is `dead` (dead letter) with a short error code; `failed` only means a retry is scheduled. The operator sees both on `/operator` ([ADR-0022](adr/0022-observability.md)).
- The worker reads tenant data only inside `withJob`, and only while it holds the lease of a job of that tenant (RLS asks the database). It has its own role, `durchschlag_worker`, with no privilege to change a table.
- Concurrency limits: at most 2 conversions at a time on 1 OCPU (`WORKER_CONCURRENCY`, default 2); the UI shows the queue position.
- Defaults from measured job durations (docs/evidence.md): poll 500 ms, lease 15 s, renewal every 5 s; lease timers use a monotonic clock.

## Plans and billing (test mode)

- Free and Pro belong to the company; the numbers are data in `packages/core` (`PLANS`). Limits are checked on the server in the transaction of the action: finalize and invite in the web app, the AI budget in the worker. Reading, downloading and exporting never asks for a plan ([ADR-0019](adr/0019-billing-in-test-mode.md)).
- `packages/billing` is the only code that talks to Stripe, and it refuses every key that is not a test key.
- Inbox: `POST /api/stripe/webhook` verifies the signature and stores the event together with a `billing_sync` job. The worker asks Stripe for the current state and applies it through `app.apply_subscription`, which only its role may call and only with the lease of such a job.

## Load profile

Invoice volume is bursty: it peaks at **month end and quarter end**. The design is sized for the peak, and the queue absorbs the burst instead of the server.

## Scaling path (no rewrite needed)

| Stage | Change |
|-------|--------|
| Demo | Everything on one VM, PostgreSQL 17 in Docker on the same server |
| ~100 tenants | Workers on a second free VM; measure queue latency |
| ~1,000 tenants | Managed Postgres, object storage for files, multiple workers, CDN for static assets |
| Beyond | Read replicas, partition `invoices` by tenant or by year, separate validator pool |

This works because the app and the workers are **stateless**: scaling means adding machines, not rewriting code.

## Money

Amounts are stored as integer cents (or `numeric`), never floating point. In JavaScript, `0.1 + 0.2 !== 0.3`. Rounding follows the EN 16931 business rules (line totals, then document totals).

## Observability

[ADR-0022](adr/0022-observability.md).

- **Request id:** made for every request, returned as `X-Request-Id`, and the `trace_id` of every job the request creates. Pages and actions get it in `apps/web/proxy.ts`, API routes from `withRequest`.
- **Logs:** JSON lines from the web app and the worker through one allow list (`packages/core` `log-fields.ts`): ids, codes, route patterns and durations, never content.
- **Health:** `/api/health/live` (the process answers; for restarts) and `/api/health/ready` (database, queue, KoSIT, Mustang, Gotenberg; 503 with what is down; for monitoring).
- **Heartbeat:** the worker calls `WORKER_HEARTBEAT_URL` every minute while it reaches its queue. Heartbeats of the backups come with session 9.
- **Operator page:** `/operator` for `OPERATOR_EMAILS` only: jobs by state, failures, p50/p95 per job type, AI cost today, live demos.
- **Tour and first steps:** "tour done" is stored per user (`users.tour_done_at`). The checklist of a real company is computed from its data; only "number range is fine" and "do not show again" are stored (`onboarding_marks`).

## Testing strategy

| Layer | What |
|-------|------|
| Unit | Money and VAT math, including property-based tests (sums always reconcile) |
| Golden files | Fixture input → expected XML, byte-compared |
| Validation | Every generated fixture passes KoSIT in CI |
| Security | Cross-tenant negative tests, upload attack fixtures, immutability test |
| AI eval | Field accuracy, tier distribution, injection cases |
| Resilience | Kill a worker mid-job and prove the job completes |
| Load | k6: invoices per minute on 1 OCPU, recorded in `docs/evidence.md` |
