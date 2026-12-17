-- 0005: safe intake (ADR-0013). Runs as durchschlag_migrator. Schema only: the demo tenant is seed data and comes
-- from `db:seed:demo` (src/seed-demo.ts), never from a migration.
--
-- 1. The job type `convert` (DOCX/XLSX to PDF, PDF passes through; then the invoice is created).
-- 2. documents.active_content: the upload check found JavaScript or an OpenAction in a PDF. Flagged, not rejected.
-- 3. invoices.source_document_id (one invoice per uploaded document) and invoices.extraction (the ExtractionResult
--    of packages/core, validated in code like the draft).
-- 4. invoices.draft may be NULL until the invoice is reviewed: an uploaded invoice has no draft yet, and an invalid
--    placeholder draft would break every reader. From `reviewed` on, a draft is required (CHECK).
-- 5. The worker may create and advance exactly the invoice of the document named in the job it holds.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Job types: exactly JOB_TYPES of packages/core (a test compares both lists).
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE jobs DROP CONSTRAINT jobs_type_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_type_check CHECK (type IN ('noop', 'convert'));

-- ---------------------------------------------------------------------------------------------------------------
-- 2. documents
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE documents ADD COLUMN active_content boolean NOT NULL DEFAULT false;
GRANT INSERT (active_content) ON documents TO durchschlag_app;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. and 4. invoices
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE invoices
  ADD COLUMN source_document_id uuid,
  ADD COLUMN extraction jsonb CHECK (jsonb_typeof(extraction) = 'object'),
  ADD CONSTRAINT invoices_source_document_fk
    FOREIGN KEY (tenant_id, source_document_id) REFERENCES documents (tenant_id, id),
  -- Idempotent intake: the convert job can run twice, the invoice exists once.
  ADD CONSTRAINT invoices_one_per_document UNIQUE (tenant_id, source_document_id),
  ALTER COLUMN draft DROP NOT NULL,
  ADD CONSTRAINT invoices_draft_from_review CHECK (
    draft IS NOT NULL
    OR status IN ('uploaded', 'extracting', 'extracted', 'in_review')
    OR (status = 'failed' AND failed_origin = 'extracting'));

-- ---------------------------------------------------------------------------------------------------------------
-- 5. Worker access to invoices: bound to the held lease AND to the document named in that job's payload.
-- ---------------------------------------------------------------------------------------------------------------

-- The documentId of the job whose lease the transaction claims, or NULL. SECURITY DEFINER: the policy must not
-- depend on the worker's column privileges. Without a held lease the policies below are false anyway.
CREATE FUNCTION app.current_job_document_id() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT CASE WHEN j.payload ->> 'documentId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (j.payload ->> 'documentId')::uuid END
      FROM public.jobs j
     WHERE j.id = app.current_job_id()
  $$;

CREATE POLICY invoices_worker_select ON invoices FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND source_document_id = app.current_job_document_id());
CREATE POLICY invoices_worker_insert ON invoices FOR INSERT TO durchschlag_worker
  WITH CHECK (app.job_lease_held(tenant_id) AND source_document_id = app.current_job_document_id());
CREATE POLICY invoices_worker_update ON invoices FOR UPDATE TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND source_document_id = app.current_job_document_id())
  WITH CHECK (app.job_lease_held(tenant_id) AND source_document_id = app.current_job_document_id());

REVOKE ALL ON FUNCTION app.current_job_document_id() FROM PUBLIC;
-- The status guard (app.invoices_guard) calls app.allowed_transitions as the updating role.
GRANT EXECUTE ON FUNCTION app.current_job_document_id(), app.allowed_transitions() TO durchschlag_worker;
GRANT EXECUTE ON FUNCTION app.current_job_document_id() TO durchschlag_app;

-- Columns, not the table: the worker can create an invoice (status defaults to 'uploaded'), move its status (the
-- guard enforces the core state machine) and store the extraction. Never the draft, totals, number or customer.
GRANT SELECT ON invoices TO durchschlag_worker;
GRANT INSERT (tenant_id, document_type, source_document_id, extraction) ON invoices TO durchschlag_worker;
GRANT UPDATE (status, extraction) ON invoices TO durchschlag_worker;
