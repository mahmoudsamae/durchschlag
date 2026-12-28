# ADR-0006: One sandbox tenant per demo visitor

- Status: accepted
- Date: 2026-12-13, built and amended 2026-12-28 (session 8.1)

## Context
Visitors must try every feature without signing up or entering real data, without seeing each other's work, and at almost no cost.

## Options
1. One shared demo account for everyone.
2. A separate demo deployment with simplified code.
3. An anonymous session that creates its own short-lived tenant, seeded with fictitious data, on the production code path.

## Decision
Option 3. The sandbox uses the same RLS, state machine and pipeline as real tenants, with a 24 h TTL, demo watermark and AI caps.

## Consequences
- The demo proves the real system, including tenant isolation.
- Visitors cannot disturb each other.
- Needs a reliable cleanup job and seed scripts; demo limits must be configuration, not separate code paths.

## How it is built (session 8.1)

**A sandbox is an ordinary tenant.** One row in `demo_sandboxes` marks it (migration 0021). The row can only be made in the transaction that creates the tenant, so a real company can never become a demo, and its end can never be moved later. The limits are numbers in `DEMO_LIMITS` (`packages/core/src/demo.ts`), applied atomically by the database:

| Limit | Value |
|---|---|
| Lifetime of sandbox and session | 24 h |
| New sandboxes per client address and hour | 3 |
| Sandboxes that exist at once | 200 (an expired one counts until it is deleted) |
| Sandboxes being filled at once | 5 |
| Own uploads | 10 files, 2 MiB each |
| Own finalized invoices | 20 (prepared ones do not count) |
| Exports | 10 (they write files too) |

**Start.** The button loads Cloudflare Turnstile; the page itself sends nothing to Cloudflare. The server asks `siteverify` before anything is created, and checks host name and action. Every error, including "not reachable", means no sandbox. Cloudflare promises single use of a token only as best effort, so the hash of a used token is also recorded in the start transaction. Development and CI use [Cloudflare's published test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/); with `DEPLOY_ENV=production` the server refuses to start with them. The client address is stored only as a keyed hash ([ADR-0016](0016-sign-in-and-sessions.md)); without `TRUSTED_PROXY` all visitors share one bucket.

**Session.** The same cookie and table, `kind = 'demo'`. No idle limit, because a visitor has no mailbox to sign in again; the absolute end is the end of the sandbox. The database refuses a demo user a second company, any membership elsewhere, invitations, mail, a Stripe customer and an AI budget. Signing in with a real account ends the demo first.

**Seed.** The example data goes through the real commands (upload, review, finalize, Storno, receiving) and the real worker, so every file is accepted by KoSIT and Mustang. The visitor's page asks for the next step again and again; every step can be repeated. If a service is down, the sandbox opens incomplete and says so.

**Real companies first.** A trigger gives jobs of a sandbox a lower priority, which no caller can choose. A running job is not interrupted.

**Inside.** The banner is on every page. Team, plan and IBAN changes are refused on the server and explained. A sandbox never reaches a model. Every final file says "DEMO – keine gültige Rechnung": across each PDF page and in BT-22 of the XML. The worker decides this from the tenant.

**Deletion.** Every minute the worker claims a sandbox that ended at least 5 minutes ago, deletes its files and then its rows in one transaction. Rows go only through `app.purge_demo_sandbox`, which only the worker role may call and which refuses everything but an expired sandbox that this worker has claimed. The guards of finalized invoices and of the audit log allow `DELETE` for exactly that case ([ADR-0017](0017-finalize-artifacts-storno-audit.md)). A crash leaves the sandbox row in place, and the next round continues.

**Rejected:** a switch or role that skips the guards (it could also hit a real company); a separate demo code path; a nightly reset of one shared company, which was the state before.

**Accepted:** a fixed one-hour window allows up to 6 starts across its edge. Someone can still copy the XML and remove the note by hand; the seller in it is fictitious unless they type their own.
