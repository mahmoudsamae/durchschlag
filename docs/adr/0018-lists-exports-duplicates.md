# ADR-0018: Lists, dashboard, exports and duplicate detection

- Status: accepted
- Date: 2026-12-19

## Context

After session 7.2 a company could upload, review, finalize and download one invoice. It could not see the others, warn about a likely duplicate, or hand a tax advisor a complete archive. Session 7.3 adds those surfaces without changing the frozen invoice contracts of `packages/core` except the additive job type `export`.

## Decisions

### 1. Keyset list, not OFFSET

`/invoices` pages by `(sort_key, id)` with `id` as the tie-breaker. `OFFSET` skips or repeats rows when invoices are inserted while someone pages. The default sort key is `invoices.sort_date`, a real `date` kept by trigger: the draft issue date when it is a calendar date, otherwise `created_at` in Europe/Berlin. A text-to-date cast is not immutable and is not indexed.

Search uses `pg_trgm` GIN indexes on buyer name and invoice number. The extension is trusted; the migrator may create it.

The first list measurement on 10 000 rows took 942 ms for page 1. The policies called `app.can_read(tenant_id)` with the row's tenant. PostgreSQL treated that STABLE function as a per-row filter (about 10 000 membership lookups), could not walk `invoices_tenant_sort_date_id_idx` with `LIMIT`, and sorted the whole tenant. Migration `0016_rls_initplan.sql` rewrites every tenant-scoped app policy to the row-independent InitPlan form:

```sql
tenant_id = (SELECT app.current_tenant_id())
AND (SELECT app.can_read(app.current_tenant_id()))
```

The same pattern applies to `can_write` and `is_owner`. On `tenants` the key is `id`, and the helpers still receive `app.current_tenant_id()`, never the row. Security meaning is unchanged: a row is visible only when it belongs to the current tenant and the current user may read, write, or own that tenant. A test lists `pg_policies` and fails if any policy still passes a column into `can_read`, `can_write`, `is_owner` or `member_role`. After the rewrite, and after `ANALYZE` so the planner sees 10 000 rows, page 1 is an Index Scan on `invoices_tenant_sort_date_id_idx` with no Sort node (`docs/evidence.md`).

### 2. Printed number is not BT-1

Drafts have no invoice number ([ADR-0005](0005-invoice-number-at-finalize.md)). Duplicate detection still needs the number printed on the uploaded Word, Excel or PDF. The extract job reads it from the text model and stores `invoices.printed_number`. That column never becomes BT-1 and never enters XML.

### 3. Duplicate warnings never block

Upload of the same bytes stays one document (`UNIQUE (tenant_id, sha256)`). The company upload screen names the first upload time and links to the invoice. Review warns, and does not refuse confirm, when another invoice of the same buyer has the same printed or assigned number, or the same gross total within 30 days.

### 4. Exports

Advisors may export (`invoice.export`) but cannot insert jobs. `app.request_export` is `SECURITY DEFINER`, checks `can_read`, writes `exports` and `export_invoices`, and enqueues `{ exportId }`. Only `finalized`, `sent` and `cancelled` invoices with `artifacts_status = ready` enter. Drafts never do. A cancelled invoice and its correction both enter when they fall in the range or selection.

The GoBD ZIP holds each archived PDF and, when present, the XRechnung XML, plus `index.csv`, `index.xml`, `manifest.json` and the current audit head hash. Before a file is added, its sha256 is computed again and compared with `invoice_artifacts`. A mismatch fails the export (`artifact_hash_mismatch`) and is audited. The ZIP is written with the same deterministic writer as the OOXML fixtures, streamed to a temp file, and read back in tests with the same safe reader as uploads.

The accounting file is labelled `CSV für die Buchhaltung (DATEV-ähnlich, kein zertifiziertes DATEV-Format)`. It is semicolon-separated UTF-8 with a BOM and a German decimal comma. It is not DATEV EXTF. Cells that start with `=`, `+`, `-`, `@`, tab or CR get a leading apostrophe.

Download uses a 5-minute signed URL of scope `export`. The selection is refused above 500 invoices or 200 MiB of archived files. Both the number shown while the export waits and the one in the audit log count invoices, not files (`0018_export_count.sql`; before, an invoice with PDF and XML counted twice).

### 5. Leftovers

Owners and members may delete a learned template. Advisors read the list only. Storage cleanup is a worker loop, not a tenant job. Files younger than 24 hours stay. Keys under `.../artifacts/` are never deleted. `STORAGE_CLEANUP=dry-run` logs keys; `STORAGE_CLEANUP=1` unlinks unreferenced keys.

## Consequences

The development database is not migrated by the 10 000-row measurement: `db:explain:list` uses a throwaway database. That command runs `ANALYZE invoices` after the seed so the planner sees the real row count. The CSV is honest about what it is not.
