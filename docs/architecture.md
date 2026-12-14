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

## Invoice state machine

```
uploaded → extracting → extracted → in_review → reviewed → validated → finalized → sent
                │                                   │
                └──────► failed (retryable) ◄───────┘ validation_failed → back to in_review
finalized ──► (only) cancelled by a Stornorechnung, never edited
```

- The database enforces the transitions of the core state machine (`packages/core` `TRANSITIONS`): a trigger on `invoices` rejects every other status change. `failed` records where it failed, and a retry may only return there; `cancelled` requires a reference to a finalized cancellation document (381). Illegal transitions raise an error.
- `finalized` is the point of no return. It is reached only through `app.finalize_invoice`, which assigns the invoice number in the same transaction ([ADR-0005](adr/0005-invoice-number-at-finalize.md)); from then on the content is read-only (trigger) and the row cannot be deleted. XML and PDF are generated after the commit (`artifacts_status`), then hashed.

## Asynchronous pipeline

- Upload returns `202 Accepted` with a `job_id`. The UI shows the status in real time.
- Postgres is the queue: `SELECT … FOR UPDATE SKIP LOCKED` (or pg-boss). No Redis is needed at this scale.
- Each job has a **lease**. If a worker dies, the lease expires and another worker picks the job up.
- **Idempotency:** a unique `(tenant_id, file_sha256)` prevents double processing; each side effect (email sent) is recorded once.
- Retries use exponential backoff with jitter. After N failures the job goes to `failed` (dead letter) and is visible in an admin view.
- Concurrency limits: at most 2 conversions at a time on 1 OCPU; the UI shows the queue position.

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

- A `trace_id` follows each invoice from upload to archive, across the app, the worker, n8n and the validator.
- Structured JSON logs with ids only, no invoice content.
- Metrics: queue depth, p95 processing time per step, validation failure rate, AI cost per invoice, tier distribution.
- Heartbeats (Healthchecks) for the worker, the backups and the nightly demo reset.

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
