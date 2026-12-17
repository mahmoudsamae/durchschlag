# ADR-0012: Job queue

- Status: accepted (session 5, part 1)
- Date: 2026-12-17
- Builds on [ADR-0003](0003-postgres-as-queue.md) (Postgres is the queue) and [ADR-0008](0008-database-access-model.md) (roles, RLS, `withTenant`).

## Context

Intake, extraction, conversion and validation take seconds and must not run inside an HTTP request (ADR-0003). ADR-0003 says "jobs are rows with status, lease expiry and attempt count" and stops there. Three questions were open:

1. **How does a worker see jobs of every tenant without being able to read every tenant's data?** The runtime role `durchschlag_app` works inside one tenant at a time (RLS plus membership). A worker has no user and no membership, and it must claim work across tenants.
2. **What stops two workers from running one job, or a slow worker from finishing a job another worker already took?**
3. **What does a duplicate upload or a double enqueue do?**

## Decision

1. **Two tables, both with RLS enabled and forced** (migration `0004_documents_jobs.sql`).
   - `documents`: `UNIQUE (tenant_id, sha256)`, so the same bytes uploaded twice are one document. The storage key must start with `<tenant id>/` (CHECK), the display name has no separators or control characters. Nobody at runtime can update or delete a row.
   - `jobs`: `UNIQUE (tenant_id, type, dedupe_key)`, so enqueueing is idempotent (`INSERT ... ON CONFLICT DO NOTHING`, then read the existing id). The payload is a JSON object of at most 1 KB; `JobPayloadSchema` in `packages/core` allows named UUIDs only, so file content, file names and personal data cannot be put there. `type` and `status` are CHECK constraints that mirror `JOB_TYPES` and `JOB_STATUSES` of core (a test compares them). `failed` means "the last attempt failed, a retry is scheduled"; `dead` means "no attempts left, a person must look".

2. **A third role, `durchschlag_worker`**, same attributes as the app role (`NOBYPASSRLS`, `NOINHERIT`, owns nothing, member of no role). It has **no privilege to change a job**. It can only execute five `SECURITY DEFINER` functions (owned by the migrator, empty `search_path`):
   - `app.claim_jobs(worker_id, limit, lease_seconds)`: `FOR UPDATE SKIP LOCKED`. Claimable: queued or failed and due, **or running with an expired lease**. Returns job id, tenant id, type and attempt, nothing else. An expired job that has used all its attempts becomes `dead` (`lease_expired`) instead of running again, so a job that kills its worker cannot loop forever.
   - `app.renew_lease`, `app.complete_job`, `app.fail_job`, `app.release_job`.
   - `fail_job` backs off exponentially with equal jitter: `min(base * 2^(attempt-1), 1 h) * [0.5, 1)`. Equal jitter keeps every delay at least as long as the one before it, which also makes the behaviour testable. After `max_attempts` (or for a non-retryable error) the job is `dead`. The stored `last_error` is a short code, never a message, because messages can quote invoice content.

3. **Fencing with `(job_id, worker_id, attempt)`.** `attempts` counts claims and is the fencing token. Renew, complete, fail and release succeed only while the row is `running`, locked by that worker, at that attempt. A worker that was paused past its lease and wakes up gets `false` and must discard its result. `release_job` (graceful shutdown) keeps `attempts`, so an attempt number never repeats and a stale holder can never match a later claim. The price: a released job has used one attempt.

4. **Worker data access is bound to the held lease.** The worker role has no policy-free access to tenant data. Inside `withJob({tenantId, jobId, workerId, attempt}, fn)` the transaction sets `app.tenant_id`, `app.job_id`, `app.worker_id` and `app.attempt`; the worker's RLS policies on `documents` and `jobs` call `app.job_lease_held(tenant_id)`, which is true only if that job is `running`, locked by that worker, at that attempt, for exactly that tenant, with an unexpired lease. Everything else sees zero rows. The worker may read the payload and trace id of its own job (column privilege) and the documents of that job's tenant. It cannot write any table.

5. **The runner (`apps/worker`)**
   - Polling loop with a concurrency limit (default 2), a lease renewal every third of the lease, and a handler registry by job type. Handlers run at least once and must be idempotent.
   - **A worker that cannot prove it holds the lease stops working.** Renewal refused: abort the handler. No successful renewal before the lease would have run out (database unreachable): abort the handler locally. Found while testing: with a free slot a worker re-claims its own expired job, so the runner aborts the old attempt and starts the new one only after the old one settled. Never two handlers for one job in one process.
   - SIGTERM and SIGINT stop claiming, wait up to `WORKER_SHUTDOWN_MS` for running jobs, then abort and release the rest (back to `queued`, no failure counted).
   - JSON logs with `worker_id`, `job_id`, `trace_id`, type, attempt, duration and a code. The logger's field type is the policy: there is no field for a payload, a file name or an error message.

6. **Enqueue and document registration are repository functions in `packages/db`** (`enqueueJob`, `registerDocument`), called inside `withTenant`, so a job can be enqueued in the same transaction as the invoice change that needs it (the benefit named in ADR-0003). The tenant comes from the transaction context, never from a parameter.

## Alternatives considered

- **pg-boss** (named in ADR-0003). It would save the loop and the retry code, but it owns its own schema and runs as one privileged role, so the cross-tenant claiming would not be bounded by the access model of ADR-0008, and the fencing and lease-bound data access above would not exist. About 150 lines of SQL and 300 of TypeScript are cheaper than an exception to the access model.
- **Worker with `BYPASSRLS`.** Simplest, and any bug in a handler could read any tenant. Rejected: the point of ADR-0002/0008 is that a bug cannot leak.
- **Worker access by tenant id only** (set `app.tenant_id` and read). A handler that passes the wrong tenant id would read that tenant. Binding to the held lease costs one function call per row policy check and makes a wrong id return nothing.
- **`SELECT ... FOR UPDATE` held for the whole job** instead of a lease. Holds a connection and a transaction per running job, and a dead worker's lock is released only when the server notices the connection is gone.
- **A clock in the worker for expiry.** Expiry decisions are made by the database (`now()`), so worker clocks do not matter for claiming.

## Consequences

- A bug in a job handler can read only the documents of the tenant of the job it holds, and only while it holds it. Honest limit: someone who steals the worker credentials can claim every job and then read what those jobs may read. The role bounds bugs, not a compromised worker.
- Delivery is **at least once**. A crash after a side effect and before `complete_job` runs the job again; every side effect must be idempotent (AGENTS.md rule 9). The lease must be longer than the worst pause of a healthy worker.
- Recovery after a worker dies takes up to one lease (default 30 s, 15 s since ADR-0013) plus a poll interval.
- Part 2 adds the real handlers, upload and file storage. `JOB_TYPES` grows with them (migration for the CHECK, core constant, and the existing comparison test). Session 6 added `extract`, enqueued by `convert` through `app.enqueue_extract()` (ADR-0014): the worker role still has no privilege on `jobs`.
- `bootstrap` now needs `DB_WORKER_PASSWORD`; the worker needs `WORKER_DATABASE_URL`.

## Open questions

- ~~Lease and poll defaults (30 s, 1 s) are guesses until a real handler's duration is measured.~~ Resolved in [ADR-0013](0013-safe-intake.md): measured, now 15 s and 500 ms.
- ~~Local lease expiry uses the wall clock of the worker; a clock jump could abort a handler early.~~ Resolved in [ADR-0013](0013-safe-intake.md): lease timers use `performance.now()`; a test steps the wall clock by one hour during a claim.
- A released job counts as an attempt. If rolling deploys release long jobs often, `release_job` should return the attempt, which needs a separate fencing counter.
- Admin view and alert for `dead` jobs: not built.
