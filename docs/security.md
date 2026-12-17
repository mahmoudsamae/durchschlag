# Security

Approach: think like an attacker first, then add the cheapest control that closes each path, and prove the control with a test.

## Assets

1. Invoice data of every tenant (financial and personal data)
2. Integrity of finalized invoices (legal documents)
3. Seller payment details (IBAN)
4. Secrets (API keys, database credentials, signing keys)
5. The AI budget

## Threat model and controls

| # | Threat | Control | Proof |
|---|--------|---------|-------|
| T1 | **Malicious upload**: zip bomb, XXE inside DOCX/XLSX, macro documents, remote template injection, NTLM leak through UNC links, encrypted files, exploit for the converter | Type by magic bytes only, never by name or Content-Type; 10 MB cap while streaming; OOXML checked without extraction (yauzl central directory: entry count, declared size, ratio, names, encryption; every entry inflated into a counter, so lying size headers fail); macro parts and content types rejected; DOCTYPE refused in every parsed XML part; external relationships rejected except hyperlinks to http, https and mailto; encrypted OOXML and PDF rejected; PDF JavaScript/OpenAction flagged (the viewer never runs scripts); page count and encryption read by Gotenberg inside its container; Gotenberg on the internal network only (no egress), memory limit, `no-new-privileges`, 60 s timeout; uploads behind a feature flag that refuses production until T7 exists ([ADR-0013](adr/0013-safe-intake.md)) | `apps/web/lib/intake/validate.test.ts`: generated attack files (ratio bomb, lying size, declared total, too many entries, `../` and absolute names, macro part and content type, external template and other external types, file:/UNC/smb:/javascript: hyperlinks, encrypted OOXML and ZIP entries, DOCTYPE, exe renamed to .pdf, encrypted and hex-escaped encrypted PDF), each with its exact code; `apps/worker/src/convert.services.test.ts` (real Gotenberg: page limit, unreadable file); CI job `java-tools` checks that Gotenberg cannot reach the internet |
| T2 | **Cross-tenant access (IDOR)** | `tenant_id` on every table; PostgreSQL Row Level Security, enabled **and forced** on every table; the runtime role `durchschlag_app` is not the owner, has no `BYPASSRLS` and only the privileges it needs; tenant and user context per transaction (`withTenant`), checked against membership, missing context = zero rows; the browser never talks to the database ([ADR-0008](adr/0008-database-access-model.md)); storage paths per tenant; short-lived signed URLs | Negative tests in CI against a real PostgreSQL (`packages/db`): tenant A cannot read, update, delete or insert tenant B's rows; no context = no rows; the app role cannot disable RLS, switch roles or read `pg_authid`. Queue and worker ([ADR-0012](adr/0012-job-queue.md)): the worker role `durchschlag_worker` has no write privilege and sees no `documents` or `jobs` row outside `withJob`; inside it only the tenant of the job it holds, only with the right worker id and attempt, and not after the lease expired or was taken over; the app role cannot call any queue function and cannot update or delete jobs or documents; the storage key of a document must start with its own tenant id. File access ([ADR-0013](adr/0013-safe-intake.md)): files only through HMAC-signed URLs (5 minutes, bound to tenant and document, verified against the tenant of the request), fixed `application/pdf`, `nosniff`, safe `Content-Disposition`, `sandbox` CSP; storage keys exactly `<tenant>/<sha256>`, write-once; the worker may change only the invoice of the document named in the job it holds: `apps/web/lib/intake/signing.test.ts` and `routes.test.ts` (tampered, expired, other tenant: refused), `packages/db/src/intake.test.ts` |
| T3 | **Prompt injection / invoice fraud** | See [ai-strategy.md](ai-strategy.md#4-prompt-injection-defence) | Adversarial fixtures in the eval suite |
| T4 | **Tampering with finalized invoices** | Database trigger on `invoices` (binds every role, including the table owner): once finalized, the content (draft, totals, number, year, document type, customer, tenant) never changes and `DELETE` is always rejected; only the status changes of the core state machine, `artifacts_status` and `updated_at` are allowed. Numbers only through `app.finalize_invoice` (no column privilege, deferred check). Corrections only through a cancellation invoice (Stornorechnung, 381) referenced by the cancelled invoice ([ADR-0005](adr/0005-invoice-number-at-finalize.md)). Later: append-only audit log with a hash chain; sha256 stored for every final file | `packages/db/src/immutability.test.ts`: changing draft, totals, number, document type or customer of a finalized invoice and deleting it fail for the app role and for the owner; illegal transitions fail. Audit-chain verification job: later |
| T5 | **Account takeover** | Magic-link login with rate limits; short session lifetime; optional TOTP for owners; generic responses (no account enumeration) | Rate-limit tests |
| T6 | **Privilege misuse** (e.g. tax advisor role) | Role-based access: owner, member, advisor (read-only); advisor access through an explicit grant with an expiry date (enforced by a database constraint and by the RLS policies); every access logged | Permission matrix tests (`packages/db/src/advisor.test.ts`: advisor reads, cannot write, reads nothing once expired; only owners manage memberships). Access logging: later |
| T7 | **Denial of wallet** (burning the AI budget) | Cloudflare Turnstile on upload; per-IP and per-tenant rate limits; daily caps; WAF kill switch | Load test shows caps hold |
| T8 | **Leaked secrets** | No secrets in repo, logs or command lines; `.env` mode 600 on the server; secret scanning and Dependabot on GitHub; separate secrets per environment | GitHub secret scanning enabled |
| T9 | **Supply chain** | Pinned exact versions (no `latest`); lockfile installed with `--frozen-lockfile`; pnpm refuses releases younger than 14 days (`minimumReleaseAge`); CI runs `pnpm audit --prod --audit-level=high` and fails on any known high or critical advisory in production dependencies (dev dependencies and moderate/low advisories are not gated); minimal base images | CI job `verify`, step "Audit production dependencies" |
| T10 | **Infrastructure exposure** | No open inbound ports; admin only over Tailscale; public traffic only through Cloudflare Tunnel with a path allowlist | External `nmap` shows all ports closed |
| T11 | **Data loss** | Nightly encrypted (age) offsite backups; regular restore drill; rebuild-from-repository drill | Times recorded in `docs/evidence.md` |
| T12 | **Unauthenticated internal services**: the KoSIT validator daemon, the Mustang validation wrapper and Gotenberg have no authentication. Anyone who can reach them can make them parse arbitrary XML and PDF, or render arbitrary HTML (Chromium) | **Internal network only, never published beyond `127.0.0.1`.** Production: no `ports:` mapping, no route in the Cloudflare Tunnel allowlist, only the worker can reach them. Development (root `compose.yaml`): ports bound to `127.0.0.1` only, because Docker publishes nothing from an `internal: true` network (tested 2026-12-14). Java containers: non-root, read-only root filesystem, `tmpfs /tmp`, all capabilities dropped, `no-new-privileges`. The wrapper limits bodies to 20 MiB, runs 2 validations with a queue of 8 (503 beyond), times out after 60 s, and parses Mustang's report with DTDs and external entities disabled. Mustang's own logging is off because it quotes invoice values; the wrapper logs status, size and time only ([ADR-0009](adr/0009-hybrid-pdf-generation.md)). Sources: validator `docs/daemon.md`, [spike 01](spikes/01-einvoice-pipeline.md) | Compose file review in CI; CI job `java-tools` checks 413/415 and that the wrapper logs contain no invoice values; external `nmap` (T10) |

## Secure defaults

- Deny by default: a new table without an RLS policy is unreadable.
- Validate at the boundary: zod schemas for every API input.
- Security headers (CSP, HSTS, X-Content-Type-Options, frame-ancestors).
- Logs carry `trace_id` and `tenant_id`, never invoice content, IBANs or tokens.
- OWASP ASVS Level 2 used as the checklist for reviews.

## References

- OWASP ASVS: https://owasp.org/www-project-application-security-verification-standard/
- OWASP XXE Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/XML_External_Entity_Prevention_Cheat_Sheet.html
- OWASP File Upload Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html
- OWASP Top 10 for LLM Applications: https://genai.owasp.org/
- PostgreSQL Row Security Policies: https://www.postgresql.org/docs/current/ddl-rowsecurity.html
