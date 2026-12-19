# ADR-0008: Database access model

- Status: accepted (prompt 04, part 1)
- Date: 2026-12-14
- Refines [ADR-0002](0002-multi-tenant-rls.md): the "service-role key" mentioned there belongs to a hosted database that we no longer use; its place is taken by the two roles below.

## Context

Tenant isolation must not depend on every query in application code being right (ADR-0002). The earlier plan assumed a hosted Supabase database, where the browser can query the database directly and a service-role key bypasses RLS. We run on our own server, and the auth provider is still open (session 7).

## Decision

1. **Plain PostgreSQL 17**, provider-agnostic, on our own server (local: Docker in WSL, CI: a service container). No hosted database.
2. **The browser never talks to the database.** Only server code does, through `packages/db`.
3. **Two roles.**
   - `durchschlag_migrator` owns the schema and runs migrations. It has `BYPASSRLS` (see 6).
   - `durchschlag_app` is the runtime role: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT`, owns nothing, is a member of no role, and has only `SELECT`, `INSERT`, `UPDATE`, `DELETE` on the tenant tables (on `tenants`: `SELECT` and `UPDATE (name)`). No `TRUNCATE`, no access to `schema_migrations`, no `CREATE` in `public`.
4. **Every table has `tenant_id`** (except `tenants`, whose row is the tenant), and **RLS is ENABLED and FORCED** on every table.
5. **Tenant context per transaction.** `withTenant({ tenantId, userId }, async (tx) => ...)` opens a transaction and sets `app.tenant_id` and `app.user_id` with `set_config(..., true)`, the parameterized form of `SET LOCAL`; both ids must be UUIDs. Policies read them with `NULLIF(current_setting('app.tenant_id', true), '')::uuid`. The `NULLIF` matters: on a pooled connection the setting is `''`, not `NULL`, after the transaction that set it, and casting `''` would raise an error instead of returning nothing. **Missing context = zero rows** (fail closed).
6. **Policies check membership, not just the tenant id.** A row is visible only if `tenant_id` is the current tenant **and** the current user is a member of it: owners and members read and write, advisors read only while `advisor_expires_at` lies in the future, and only owners manage memberships and rename the tenant. The membership lookup is one `SECURITY DEFINER` function (`app.member_role`) with an empty `search_path`; it answers only for the current tenant. It must read `memberships` without passing through the policies of `memberships`, which call it (a policy that queried its own table would recurse). Under `FORCE ROW LEVEL SECURITY` that needs an owner with `BYPASSRLS`, hence the migrator's attribute. The migrator owns the tables and could disable RLS anyway, so this adds no power. The app role never has it. The policies call `can_read`, `can_write` and `is_owner` with `(SELECT app.current_tenant_id())`, never with the row's tenant column: a column argument is evaluated once per row and stops the planner from walking an ordered index with `LIMIT` (migration 0016, [ADR-0018](0018-lists-exports-duplicates.md)).
7. **No pool is exported.** `packages/db` exports `withTenant`, `createDb` (a handle with `withTenant` and `close` only), `closeDb` and a small invoice repository. The transaction handle refuses to work after its callback ended.
8. **Migrations: plain SQL files** `packages/db/migrations/NNNN_name.sql`, applied in order by our **own minimal runner** (about 100 lines) with driver `pg`: one transaction per file, a sha256 checksum per file in `schema_migrations`, and it refuses to continue when an applied file was changed or deleted, when a new file sorts before an applied one, or when a number is used twice. An advisory lock serializes parallel runs. Line endings are normalized before hashing. Why not a tool: the property we need (refuse edited files) is small and fully tested here, and a dependency for about 100 lines is not worth it. To my knowledge `node-pg-migrate` records applied names without verifying their content; that was not re-checked against its current documentation.
9. **Draft validation in code.** `invoices.draft` is `jsonb` that the database only checks to be an object; `insertInvoice` and `getInvoice` validate it with `InvoiceDraftSchema` of `packages/core` on every write and every read. The tenant of a new row comes from the transaction context (`app.current_tenant_id()`), never from a parameter.
10. **Enums are CHECK constraints** that mirror `packages/core` exactly: invoice `status` (the 11 states), `failed_origin` (`extracting`, `reviewed`; set exactly when `status = 'failed'`), `document_type` (`380`, `381`), membership `role`. Tests compare the constraints with the core constants. Totals are `bigint` cents, NULL as a group until computed.

## Setup

- `bootstrap` (operator command, superuser connection `DB_ADMIN_URL`) creates or updates both roles and the database, idempotently: `REVOKE ALL ON DATABASE ... FROM PUBLIC`, `CONNECT` for the two roles, `public` schema owned by the migrator with no rights for `PUBLIC`.
- Credentials only through the environment: root `.env` locally, generated per run in CI. Nothing is committed. The CI service container's own superuser password is a fixed, labelled throwaway value; the container lives only for that job.
- Local database: `packages/db/docker-compose.yml`, `postgres:17.12-bookworm` pinned by tag and index digest, bound to `127.0.0.1:54329`.

## Additions in part 2 (migration 0003)

- **Numbering** ([ADR-0005](0005-invoice-number-at-finalize.md)): `invoice_counters` with RLS; the app role has `SELECT` only. `app.finalize_invoice` is the second `SECURITY DEFINER` function (owned by the migrator); because it runs without RLS it checks the current tenant and the write permission itself.
- **Column privileges on `invoices`:** the app role may `INSERT` only `tenant_id, id, document_type, draft, customer_id` and `UPDATE` only status, failure origin, draft, document type, customer, totals, `artifacts_status` and `cancelled_by_invoice_id`. It can never write `invoice_number`, `number_year`, `tenant_id` or `id`.
- **The core state machine in the database:** a `BEFORE UPDATE OR DELETE` trigger allows only the transitions of `packages/core` (`app.allowed_transitions()`; a test compares both), checks that `failed` records its origin and that a retry returns there, and that `cancelled` references a finalized 381 of the same tenant. A deferred constraint trigger rejects at commit any finalized invoice without a number.
- **Immutability** (security T4): finalized, sent and cancelled invoices keep their content forever and cannot be deleted; the trigger binds every role, including the owner.
- **`updated_at`** on every table, maintained by one trigger function (`now()`, the transaction start).
- Errors of these rules use SQLSTATE `55000` (object not in prerequisite state); missing permission stays `42501`.

## Evidence

- `packages/db` tests run against a real PostgreSQL, locally and in CI, in a throwaway database per run that is created, migrated with the real migrations and dropped. They cover the cases of the prompt (cross-tenant read, update, delete and insert; no context; app role cannot disable RLS, `SET ROLE` to the migrator or read `pg_authid`; advisor read-only and expiry; runner refuses edited files), plus: membership is checked, not only the tenant id; a reused pooled connection sees nothing; `row_security = off` is refused for the app role; enums match `packages/core`.
- Mutation checks while building: dropping the user check from `app.member_role` fails 5 tests; dropping the `NULLIF` fails the pooled-connection test.

## Alternatives considered

- **Hosted Supabase database:** rejected (decision 1). The browser would need direct access, and a service-role key would bypass RLS.
- **Isolation in application code only:** rejected (ADR-0002).
- **Tenant context only, without membership:** rejected. Any code path that sets the wrong tenant id would read a foreign tenant. With the membership check it also needs a user who belongs to it.
- **A third NOLOGIN role with BYPASSRLS that owns only the membership function:** slightly tighter, more moving parts. Rejected for now; revisit if the migrator credentials ever leave the deployment pipeline.
- **`node-pg-migrate`, `graphile-migrate`, Flyway:** see decision 8.

## Consequences

- A bug in a query cannot leak another tenant's rows, and a request without context sees nothing.
- Every query must run inside `withTenant`. Work that spans tenants (onboarding, admin) needs a separate, privileged path, decided with the auth provider (session 7). Until then the app role cannot create or delete tenants.
- `pnpm test` needs a running database locally (`pnpm --filter @durchschlag/db db:up`); without the settings the database tests fail with a message instead of silently skipping.
- Connection poolers must keep a transaction on one server connection (PgBouncer transaction mode does), because the context lives in the transaction.

## Open questions

- ~~Tenant creation and membership onboarding~~ Closed by [ADR-0016](0016-sign-in-and-sessions.md): `auth.create_tenant`, invitations and a `users` table; the app role still cannot `INSERT` into `tenants` and calls only that function.
- Whether the migrator keeps `BYPASSRLS` or a separate definer role is introduced (see Alternatives).
- Production: who runs `bootstrap` with superuser rights, and how the migrator credentials are stored (deployment, prompt 20).
- The VAT breakdown is not stored yet; totals are stored once computed from draft and master data.
