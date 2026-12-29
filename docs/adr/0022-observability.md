# ADR-0022: Observability

- Status: accepted
- Date: 2026-12-29

## Context

Before the deployment (session 9) we must see from outside whether the installation works, and find out why a job failed, without the logs becoming a second, badly protected copy of the invoices. The web app had no structured logs, there were no health checks, and nobody would have noticed a dead worker. One small server: no external monitoring stack.

## Decisions

### 1. One allow list for every log line

`packages/core` (`log-fields.ts`) names the fields a log line may have and the shape of each value. The web app and the worker both write through it, one JSON object per line on stdout.

- An unknown field is dropped. A value of the wrong shape becomes `invalid`, so an error message passed as `code` cannot leak, whatever the types say at the place that logs.
- **Logged:** time, level, a fixed message, request and job id, job type, route **pattern** (`/invoices/[id]`), method, status, duration, a short error code or the class name of an error, the figures of an AI call, storage keys (tenant id and sha256).
- **Never logged:** document content, file names, names, addresses, email addresses, IBANs, invoice numbers, tokens, cookies, keys, error messages and stack traces, the address that was asked for (sign-in links carry a token), request headers, client IPs.
- A test forbids `console.*` in the web app.

### 2. One request id, down to the job

- 32 hex characters, made by us for every request. What a client sends as `X-Request-Id` is ignored. It is returned in `X-Request-Id`.
- It becomes `trace_id` of every job the request creates. The transaction carries it as a setting (`app.trace_id`) and the column default reads it, so exports, received files and Stripe events have it without a change to their functions. A job made by a job keeps the id.
- Pages and server actions get it from `proxy.ts`, API routes from `withRequest`. The proxy must **not** cover `/api`: Next.js buffers bodies there and cuts them at 10 MB, which would break the streamed uploads and the signature check of the Stripe webhook. A test checks that every API route is wrapped.

### 3. Two health addresses

| Address | Asks | Meaning | Use |
|---|---|---|---|
| `/api/health/live` | nothing | the process answers | restart a container |
| `/api/health/ready` | database, queue, KoSIT, Mustang, Gotenberg | the work can be done; else **503** | monitoring, never a restart |

- A restart on `ready` would restart a healthy web app because a validator is down.
- Checks run side by side with a 2 s timeout. The answer is kept for 5 s and asked for once at a time, so the open address cannot be used to load the validators.
- `queue` is down when the oldest due job has waited longer than 5 minutes: the worker is dead or stuck. It is also down when the database is, because then nobody knows.
- The public answer says `up` or `down` per name and nothing else: no numbers, versions, addresses or error texts. With `Authorization: Bearer <HEALTH_TOKEN>` (32+ characters, compared in constant time) it adds queue depth, oldest age and latencies. Without a configured token nobody gets them.

### 4. Dead man's switch

The worker calls `WORKER_HEARTBEAT_URL` every minute (Healthchecks style); the service behind it raises the alarm when the calls stop. It works when the whole server is gone, which no check on the server can.

- The call is only made when the queue answered a claim or a lease renewal within the last minute, so a process that is alive but stuck goes silent too.
- Whoever knows the URL can fake the sign of life: it is a secret, hidden from a printed config, never logged, https only except on this machine, redirects are not followed.

### 5. The operator page

`/operator` shows jobs by state, failures and dead jobs by type and code, p50 and p95 per job type (24 hours), the AI cost of the day and the live demos. Server-rendered, no external service.

- Only for the addresses in `OPERATOR_EMAILS`, and only with a real sign-in. No role of a company gives the right, a demo never has it, unset means nobody. Everybody else gets a 404.
- The figures come from `SECURITY DEFINER` functions in the schema `ops` that return counts, codes and durations, never a tenant, person or document.
- `jobs.started_at` and `finished_at` are set by a trigger. Jobs from before the migration have none and are left out; nothing was filled in afterwards.

## Known limits

- The app role may call the `ops` functions, so a compromised web server could read these totals. The page is the gate, not the database.
- For pages the log has the start of the request, not its status or duration: the proxy runs before the page. API routes have both.
- `failures` counts what the `jobs` table holds now; there is no history.
- No alerts by mail and no status page: [roadmap.md](../roadmap.md).

## Consequences

- A new log field needs an entry in the allow list and its test.
- A new API route needs `withRequest`, a new page its pattern in `routes.ts`; tests fail otherwise.
- Session 9 sets `HEALTH_TOKEN`, `WORKER_HEARTBEAT_URL` and `OPERATOR_EMAILS`, and points the container health check at `live`.
