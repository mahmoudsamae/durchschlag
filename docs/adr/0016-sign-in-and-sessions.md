# ADR-0016: Sign-in and sessions

- Status: accepted (session 7, part 1)
- Date: 2026-12-18
- Builds on [ADR-0002](0002-multi-tenant-rls.md) and [ADR-0008](0008-database-access-model.md). Closes the open question of ADR-0008 about tenant creation and membership onboarding, and replaces the hosted auth provider that earlier documents assumed.

## Context

Until now every request ran as one fixed demo user in one demo tenant. Real use needs accounts, a way to sign in, tenants a person can create and belong to (several, for an advisor), roles, invitations, and the seller master data that every invoice takes its seller and IBAN from.

Constraints that shape the choice:

- The database is plain PostgreSQL with our own roles, row level security enabled and forced, and an app role without `BYPASSRLS` (ADR-0008). Whatever handles accounts must work inside that model.
- No passwords. Sign-in is by a link sent to the person's mailbox (decided before this session).
- Mail scanners and link previews open links by themselves.
- The server is small (4 GB). No Redis ([ADR-0003](0003-postgres-as-queue.md)): state lives in PostgreSQL.

## Options

**A library.** Checked against the criteria of the session: fits our model, small attack surface, exact pinned version at least 14 days old.

| Option                            | Verdict                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth.js with a PostgreSQL adapter | The adapter wants its own pool with read and write on its own `users`, `sessions` and `verification_token` tables, outside any tenant or user context. Under forced RLS that means either giving the app role broad table rights it must not have, or a second privileged connection. It also brings OAuth, JWT and cookie machinery we do not use. |
| Better Auth                       | Owns its schema and its migrations and expects a direct pool: the same conflict, plus a large plugin surface.                                                                                                                                                                                                                                       |
| Lucia                             | Deprecated; its own documentation now tells people to build sessions themselves.                                                                                                                                                                                                                                                                    |
| Supabase Auth (the earlier plan)  | Needs the hosted database, which ADR-0008 dropped.                                                                                                                                                                                                                                                                                                  |

**Our own implementation** on `node:crypto` and a handful of SQL functions, following the OWASP Session Management and Forgot Password cheat sheets. About 400 lines of application code. No new runtime dependency, so no age question.

## Decision

**Own implementation.** The reasons are the criteria: it fits the database model (the runtime roles get no table privilege on the account tables, only `EXECUTE` on narrow `SECURITY DEFINER` functions, the pattern of the job queue in ADR-0012), the attack surface is exactly what is listed below, and nothing new enters the supply chain. The price is that we carry the security review ourselves; the tests below are how.

### Magic link

- **Token:** 32 bytes from the system CSPRNG, shown as base64url (43 characters, 256 bits). OWASP asks for at least 64 bits for a session id and 128 for self-made ones; this is well above both. Only the **sha256** is stored. OWASP's cheat sheets do not require hashing the token; we do it so a read-only leak of the table (a backup, an SQL injection) yields nothing usable.
- **Single use, atomic:** `auth.sign_in` consumes the token with one `UPDATE ... WHERE consumed_at IS NULL AND expires_at > now() AND email = ...`. Twelve parallel clicks: exactly one wins (test).
- **Expires after 15 minutes.** OWASP gives no number ("an appropriate period"); 15 minutes covers a slow mailbox and keeps the window small.
- **Bound to the address** it was issued to: the link carries the address, the database compares it. A token for another address fails, and does not burn the token.
- **The link opens a confirm page; only a POST from that page signs in.** Mail scanners, security gateways and link previews fetch URLs automatically. If a GET signed the user in, the scanner would consume the single-use token (the real person gets "link already used") or, worse, create a session for whoever holds the scanner's result. A GET shows a button; the button posts. The page sends `Referrer-Policy: no-referrer` (OWASP Forgot Password: the page that carries a token in the URL must), `Cache-Control: no-store` and `X-Robots-Tag: noindex`.
- The **link base** is `APP_BASE_URL` from configuration, never the `Host` header of a request (OWASP: do not build such URLs from the Host header).

### No account enumeration

OWASP asks for the same message and the same response time for existing and non-existing accounts. A timing test is fragile and a promise nobody can prove, so the guarantee is structural:

- `POST /login` makes **one** database call, `auth.request_login`. It counts two rate-limit buckets and queues one mail row in `email_outbox`. It never reads `users`.
- The mail is **sent by the worker**, out of band. The worker creates the token, stores its hash and mails the link; it sends the same kind of mail to a known address (sign-in) and to an unknown one (sign-up: the user row is created when the link is used).
- Test: the same statements are run for a known and an unknown address (recorded through a transaction spy) and the answer is identical. The statement list contains no mention of `users`.
- The answer for an address that is over its own limit is the same "check your inbox". Only the client's own limit (per IP) is announced, which says nothing about any account.

### Rate limits, in PostgreSQL

Fixed windows of 15 minutes in the table `rate_limits`, one atomic `INSERT ... ON CONFLICT DO UPDATE`:

- **per address: 5**, **per client: 20**. A person asks for a link a few times a day at most; 5 leaves room for a lost mail and a typo, and 20 per client lets an office behind one address work.
- Both counters are always incremented, so a refused caller cannot probe the limit for free. Twenty parallel requests with a limit of 5 queue exactly five (test).
- Fixed windows allow up to twice the limit across a window boundary. Accepted: the point is to stop floods, and the outbox is capped too.
- **Buckets are keyed hashes** (HMAC-SHA256 with `RATE_LIMIT_SECRET`) of the address and of the client, never the plain values.

### The client address

Route handlers and server actions do not see the socket, and a header the client sends is the client's word. The earlier draft of this ADR wrapped Next.js in a custom server that stamped the socket address on every request. **That was dropped**, because the Next.js documentation rules it out for the Docker image of session 9:

- "When using standalone output mode, it does not trace custom server files. This mode outputs a separate minimal `server.js` file, instead. These cannot be used together."
- "`server.js` does not run through the Next.js Compiler or bundling process."

(Next.js 16 guide "Custom Server", `docs/01-app/02-guides/custom-server.mdx`.) We need `output: 'standalone'` for the image, so the app runs with `next dev` and `next start` on port 3001.

What replaces it:

- **In production the app is reachable only through our own proxy** (the Cloudflare Tunnel, internal network). The proxy sets **one** header with the real address, for example `CF-Connecting-IP`. `TRUSTED_PROXY` names that header, and **only that header** is read, and only if it holds a single valid address (a list, a malformed value or a missing header give no address). `X-Forwarded-For` is refused as a value of `TRUSTED_PROXY`: a client can write it.
- With `DEPLOY_ENV=production` and no `TRUSTED_PROXY` (or no `RATE_LIMIT_SECRET`) **the app refuses to start**: the check runs in `instrumentation.ts`, when the server starts, and not in `next.config.ts`, because a Docker build has no runtime settings.
- **Without `TRUSTED_PROXY` (development) there is no client address.** Every request counts against the per-address buckets and one shared "local" bucket (20 per 15 minutes for the whole machine, which is plenty for one developer). X-Forwarded-For, CF-Connecting-IP and the rest are ignored.
- The bucket keeps the **HMAC** (SHA-256 under `RATE_LIMIT_SECRET`) of the address, never the address. IPv6 clients count as their /64.
- Tests: with `TRUSTED_PROXY` unset, `X-Forwarded-For` and `CF-Connecting-IP` are ignored and the bucket is the shared one; with it set, only the named header counts and a spoofed `X-Forwarded-For` changes nothing; the start-up check is tested for production with and without each setting.
- What this does **not** protect against: a proxy that passes a client-written copy of the trusted header through. Cloudflare overwrites `CF-Connecting-IP`, and the deployment must keep the app unreachable except through the proxy (security.md, T10).

### Sessions

- **Id:** 32 random bytes, base64url, stored as **sha256** (so a leaked table cannot be replayed). OWASP: at least 128 bits for self-made ids.
- **Cookie:** `__Host-durchschlag_session`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`. `__Host-` is what OWASP recommends for session ids: the browser refuses it unless it is Secure, has `Path=/` and no `Domain`, so no subdomain can plant one. `Lax` (OWASP allows `Strict` or `Lax`) keeps a link from a mail working while stopping cross-site POSTs. `Max-Age` equals the absolute lifetime; the server decides the real end.
- **New session id** on sign-in, on creating a company, on switching company and on accepting an invitation (OWASP: renew the id after any privilege change). A step-up sign-in ends the session that came with it: one browser, one session. A role change or a removal cannot rotate the other person's cookie, so it **ends their sessions in that company** (a database trigger); they sign in again and get a new id.
- **Timeouts:**

  |          | Value    | Reason                                                                                                     |
  | -------- | -------- | ---------------------------------------------------------------------------------------------------------- |
  | Idle     | 2 hours  | Decided by the owner of the project.                                                                       |
  | Absolute | 12 hours | Decided by the owner of the project: one working day and a margin. Never extended, not even by a rotation. |

  OWASP's examples are shorter: idle 15 to 30 minutes for low-risk applications, an absolute timeout of 4 to 8 hours; NIST SP 800-63B-4 suggests at most 1 hour of inactivity at assurance level 2 and 24 hours overall. Our idle time is **above** those examples. What compensates: sign-in costs a click on a mail, not a password to remember, so a short timeout would be paid in daily friction; and the actions that matter most do not rely on the long session at all (step-up, next section). To be revisited with real use.

- **Sliding:** `last_seen_at` is updated at most once a minute.
- **Sign out, and "sign out everywhere"** (every session of the user).
- **Resolved on the server for every page, server action and route handler.** The tenant is the one of the session; a tenant id from a request is only ever a **choice**, checked against the memberships by the database (`auth.switch_session`). The role is read from the memberships on every request, so a removed member or an expired advisor loses access on the next click even if a session row still points at the company.

### Step-up for what hurts

Changing the IBAN or BIC, inviting, changing roles and removing members need a sign-in (`authenticated_at`) within the last **15 minutes**. Otherwise nothing happens, a fresh link goes to the user's own address (it returns to the page; the destination is an allow-listed path of ours), and the page says "Bitte bestätigen Sie sich erneut". Reason: a stolen or left-open session is the usual way an IBAN gets swapped; a fresh proof of the mailbox raises the bar for exactly those actions. Every change of IBAN or BIC is written by a **database trigger** (it cannot be skipped by code) to `master_data_audit` with old and new value masked except the last four characters.

### Tenants, roles, invitations

- First sign-in without a membership: create a company and become its owner (`auth.create_tenant`; the app role still cannot `INSERT` into `tenants`). Up to 5 companies per user. A user may belong to several; the shell has a switcher.
- **Role matrix as data** in `packages/core` (`ROLE_MATRIX`), used by the server checks and tested as a table, role against action. A test compares it with the row level security policies of the database: the matrix may be stricter (an advisor does not see the team), never looser. Advisor: read and export only, always time limited (existing database constraint).
- **Invitations:** hashed token, **7 days**, bound to the invited address, single use, owner only, at most 20 open. The worker creates the token like for a login link. Accepting needs the mailbox that received it, so it is also the proof of the address and signs the person in; if somebody else is signed in in that browser the page asks them to sign out first and does not switch silently.
- **The last owner cannot leave or be demoted**: a database trigger (it locks the owner rows, so two owners cannot demote each other at the same moment).
- **Master data** in `tenant_master_data`, validated with `TenantMasterDataSchema` of `packages/core` on every read and write; owners write, every role reads (policy and action). IBAN check digits, VAT identifier format and German check digit, tax number shape: all in code, all tested.

### What the database allows

The runtime roles have **no privilege** on `users`, `login_tokens`, `sessions`, `rate_limits` and `email_outbox`. They can call only the functions of schema `auth` they need (the web role: sign-in, sessions, tenants, invitations; the worker role: claim and send mail, purge). A test lists the privileges, every `SECURITY DEFINER` function has an empty `search_path` and belongs to the migrator, and there is **no function that creates a session for a given user id**: a session is born only from a consumed login token or invitation.

## Consequences

- Sign-in works with no external service beyond a mail transport. Development uses Mailpit (`--profile dev`, bound to `127.0.0.1`); tests use an in-memory sender. A real provider comes with the deployment (session 9). With no sender configured nothing is sent and nobody can sign in: there is no fallback that prints a link.
- The web app runs with `next dev` and `next start` on port 3001, bound to `127.0.0.1` (the Gotenberg relay holds 3000 in the dev profile); standalone output stays possible for the Docker image.
- Seller data now comes from `tenant_master_data`; the review reads it from the database. The demo tenant is seeded by `db:seed:demo` with master data and a user whose address (`.invalid`) cannot receive mail.
- Anyone who can read the mailbox can sign in. That is the model of every magic link; step-up and the IBAN log narrow what a stolen mailbox buys. Two-factor sign-in (TOTP for owners) is on the roadmap, not built.
- The outbox is at-least-once: a crash between mailing and recording sends the mail again with a new link, and the new link replaces the old one, so never two working links.
- Nothing about the real client address is stored (only a keyed hash, for 24 hours). In development there is none to store.

## Alternatives not taken

- A GET that signs in directly (simpler, breaks with every mail scanner).
- Timing-equalisation to hide whether an address exists (fragile; the outbox makes the work identical instead).
- JWT sessions (cannot be revoked; we need "sign out everywhere" and instant removal).
- Redis for the rate limits (one more service for a counter PostgreSQL does atomically).

## Open questions

- A real mail provider, SPF, DKIM and DMARC: session 9.
- Two-factor sign-in for owners: roadmap.
- Whether 2 hours idle is right once real people use it.

## References

- OWASP Session Management Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html (checked 2026-12-18: id entropy, `__Host-`, Secure, HttpOnly, SameSite, idle and absolute timeouts, renewing the id after a privilege change)
- OWASP Forgot Password Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html (checked 2026-12-18: consistent message and time, random single-use expiring token, rate limiting, `Referrer-Policy: no-referrer`, no Host header in links)
