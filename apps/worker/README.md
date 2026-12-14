# @durchschlag/worker

Node worker: queue consumer and the invoice pipeline (built from prompt 08). It runs the jobs; it holds no rules of its own.

**Must NOT contain:** domain rules (they live in `packages/core`), non-idempotent side effects, logging of invoice content, IBANs or tokens, or secrets in code.
