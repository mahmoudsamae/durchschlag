# @durchschlag/db

The database layer: plain PostgreSQL 17, reached only by server code, with tenant isolation enforced by Row Level Security (enabled and forced). Decisions and reasons: [ADR-0008](../../docs/adr/0008-database-access-model.md).

**Must NOT contain:** business rules that belong in `packages/core`, an exported pool or client, queries outside `withTenant`, credentials in code, or a table without `tenant_id`, RLS and policies.

## Use

```ts
import { insertInvoice, withTenant } from '@durchschlag/db';

const id = await withTenant({ tenantId, userId }, (tx) => insertInvoice(tx, draft));
```

`withTenant` opens a transaction, sets the tenant and user context, runs the callback and commits (or rolls back on error). Without that context every table looks empty. `DATABASE_URL` is the connection of the runtime role `durchschlag_app`.

## Local database (Docker in WSL)

1. Add these keys to the root `.env` (the names are listed in `.env.example`; never commit values):

   ```
   POSTGRES_PASSWORD=            # superuser of the local container
   DB_ADMIN_URL=postgresql://postgres:<POSTGRES_PASSWORD>@127.0.0.1:54329/postgres
   DB_NAME=durchschlag
   DB_MIGRATOR_PASSWORD=
   DB_APP_PASSWORD=
   DB_WORKER_PASSWORD=           # role of the job worker (ADR-0012)
   DATABASE_URL=postgresql://durchschlag_app:<DB_APP_PASSWORD>@127.0.0.1:54329/durchschlag
   WORKER_DATABASE_URL=postgresql://durchschlag_worker:<DB_WORKER_PASSWORD>@127.0.0.1:54329/durchschlag
   ```

2. From the repository root:

   ```sh
   pnpm --filter @durchschlag/db db:up          # wsl docker compose up, 127.0.0.1:54329
   pnpm --filter @durchschlag/db build
   pnpm --filter @durchschlag/db db:bootstrap   # roles and database (superuser, idempotent)
   pnpm --filter @durchschlag/db db:migrate     # pending migrations as durchschlag_migrator
   ```

`db:down` stops the container and keeps the data volume.

## Migrations

Plain SQL in `migrations/NNNN_name.sql`, applied in order, one transaction per file, recorded with a sha256 checksum. **Never edit an applied file**: the runner refuses to continue. Add a new file instead.

## Tests

`pnpm --filter @durchschlag/db db:explain:list` seeds 10 000 fictitious invoices on a throwaway database, runs `ANALYZE invoices`, prints `EXPLAIN ANALYZE` for the list, and drops the database. It never touches `durchschlag`. `db:seed:list` writes those rows into the configured database and is never called from migrate, tests or production start.

`pnpm test` runs against a real PostgreSQL: a throwaway database per run, created, migrated with the real migrations and dropped. It needs `DB_ADMIN_URL`, `DB_MIGRATOR_PASSWORD`, `DB_APP_PASSWORD` and `DB_WORKER_PASSWORD` (root `.env` locally, generated in CI). Without them the tests fail with a message; they do not skip. Turborepo passes these four variables through (`turbo.json` in this package, `passThroughEnv`), because its strict environment mode would otherwise hide them.
