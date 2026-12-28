# @durchschlag/worker

Node worker: queue consumer and the invoice pipeline (built from prompt 08). It runs the jobs; it holds no rules of its own.

**Must NOT contain:** domain rules (they live in `packages/core`), non-idempotent side effects, logging of invoice content, IBANs or tokens, or secrets in code.

Start it from anywhere in the repository, after `pnpm build`: `pnpm --filter @durchschlag/worker start`. The script loads the root `.env` if there is one; variables that are already set win. A deployment sets them in the environment and has no such file.
