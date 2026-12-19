# ADR-0005: Assign invoice numbers only at finalization

- Status: accepted
- Date: 2026-12-14 (proposed 2026-12-13)

## Context

§ 14 Abs. 4 Nr. 4 UStG requires a unique invoice number per invoice. As far as the secondary sources go, the law does not demand a strictly gapless sequence (UStAE 14.5 Abs. 10) **[VERIFY]**, but gaps raise questions in a tax audit, so we prevent them. Two users may finalize at the same moment, a retry or a double click may finalize the same invoice twice, and drafts are often abandoned.

## Options

1. **Number at draft creation.** Every abandoned draft leaves a gap. Rejected.
2. **A PostgreSQL `SEQUENCE`.** `nextval` is not transactional: a rollback burns the number and leaves a gap. It is also not per tenant (one sequence per tenant and year would be needed). Rejected.
3. **`MAX(invoice_number) + 1` at finalization.** Two concurrent transactions read the same maximum and produce a duplicate unless the table is locked. Rejected.
4. **A counter row per tenant and year, incremented inside the finalizing transaction.** The row lock of `UPDATE ... RETURNING` serializes concurrent finalizations of one tenant and year; a rollback undoes the increment. **Chosen.**

## Decision

- The number is assigned **only at finalization**, never to drafts, and is **unique per tenant**: `UNIQUE (tenant_id, invoice_number)`.
- Counter table `invoice_counters (tenant_id, year, last_number)`, one row per tenant and year, with RLS like every table. The app role may read its own rows but has **no INSERT, UPDATE or DELETE** on it; only the numbering function writes it.
- Format `RE-<year>-<4-digit counter>`, e.g. `RE-2026-0001`. From 10000 on the number simply gets longer (`RE-2026-10000`); it is never truncated.
- **The year is the year of the issue date** in the draft (`issueDate`), so the number and the printed date always agree.
- `app.finalize_invoice(invoice_id)` does everything in **one transaction, in this order**:
  1. conditional status update `SET status = 'finalized' ... WHERE id = $1 AND status = 'validated'`. Zero rows: stop and return NULL, **no number is taken**. This makes double clicks and retries idempotent, and it locks the invoice row, so parallel calls for the same invoice wait and then find it finalized.
  2. `INSERT ... ON CONFLICT (tenant_id, year) DO UPDATE SET last_number = last_number + 1 RETURNING` on the counter (the row lock serializes the tenant's finalizations);
  3. write the number and its year.
  A rollback undoes all three: **no gap**.
- The function is `SECURITY DEFINER` (owned by the migrator), because the app role may not write the counter. It therefore runs without RLS and checks the tenant and the permission itself: only an owner or member of the **current** tenant may finalize, only invoices of that tenant are touched.
- Only this function can produce a finalized invoice: the app role has no column privilege on `invoice_number` and `number_year`, and a deferred constraint trigger rejects, at commit, any finalized invoice without a number.
- **Process around it:** validate the invoice (KoSIT) **before** this transaction with a placeholder number; generate XML and PDF **after** the commit. The frozen core state machine gets no new state: `invoices.artifacts_status` (`pending`, `ready`, `failed`) is set to `pending` at finalization, and a later job completes pending artifacts.
- After finalization the invoice is immutable (docs/security.md, T4; implemented in `packages/db` migration 0003): content columns never change, the row can never be deleted, only status changes allowed by the core state machine, `artifacts_status` and `updated_at` may change. Corrections only through a new cancellation document (381); cancelling requires a reference to a finalized 381 of the same tenant.

## Consequences

- Measured on a local PostgreSQL 17 (`packages/db/src/numbering.test.ts`, three runs): 2 tenants × 50 parallel finalizations of different invoices give each tenant exactly `0001` to `0050`, no duplicates, no gaps, in 348 to 409 ms; 10 parallel calls on the same invoice give exactly one number and move the counter by one; a rollback after the number was taken gives that same number to the next finalization; a new year starts at `0001`.
- A mutation of step 2 into "read the maximum, then write" produces duplicates in the parallel test, which the `UNIQUE` constraint rejects. The constraint is a second line of defence behind the row lock.
- Finalizations of one tenant and year are serialized. At our scale this is irrelevant; it would matter only at hundreds of finalizations per second per tenant.
- Because the year comes from the issue date, an invoice dated in an earlier year, finalized later, takes the next number of that earlier year; numbers within a year are therefore not strictly in finalization order. Back-dating should be limited by a business check before finalization.
- Invoices (380) and cancellation documents (381) share one number range per tenant and year.

## Open questions

- Whether cancellation documents (381) should get their own number range (for example `GS-`) instead of sharing `RE-`.
- Whether the issue date may lie in a past year at all at finalization, and how far back.

## Update, session 7.2 ([ADR-0017](0017-finalize-artifacts-storno-audit.md))

- **Answered: the two open questions.** Corrections (381) now have **their own range** (default prefix `RK`, counter per year); invoices keep `RE`. And back-dating is limited by the database at finalization: an issue date must not lie in the future, and must not be earlier than the latest issue date of the same range **and year** (an invoice of December finalized in January still takes the next number of the old year, if it is not older than the last one of that year).
- The counter is now per tenant, **range** and year (`invoice_counters` primary key `(tenant_id, kind, year)`); the number is `<prefix>-<year>-<counter>`. A prefix applies from a year on and cannot change for a year that already has a number; a starting number per range and year can be set only until the first number of that range and year is issued. All of this takes one lock per tenant and range, the same one finalizing takes.
- The function, `app.finalize_invoice`, keeps its signature and its idempotence (a second call returns NULL and takes no number); it now also copies the seller snapshot into the invoice and, for a correction, cancels the original, all in the same transaction. Measured again after the change: `packages/db/src/numbering.test.ts` still gives each tenant exactly `0001` to `0050` for 2 x 50 parallel finalizations.
