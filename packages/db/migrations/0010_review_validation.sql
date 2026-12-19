-- 0010: from review to validated (ADR-0017). Runs as durchschlag_migrator.
--   * who confirmed the review and when, and the review round (a rejected draft is edited and confirmed again);
--   * the frozen seller snapshot column (filled by app.finalize_invoice in 0011, never writable by a runtime role);
--   * invoice_validations: what the validation job found, append-only;
--   * the job types `validate` and `render_artifacts` and worker access bound to the invoice named in the job;
--   * the content of an invoice is locked from `reviewed` on, so `validated` really means "this draft was validated".

-- ---------------------------------------------------------------------------------------------------------------
-- invoices: review stamp and seller snapshot
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE invoices
  ADD COLUMN reviewed_by    uuid,
  ADD COLUMN reviewed_at    timestamptz,
  ADD COLUMN review_round   integer NOT NULL DEFAULT 0 CHECK (review_round >= 0),
  -- The seller as it was at finalization (TenantMasterDataSchema of packages/core: seller, contact, payment). The
  -- artifacts are rendered from this, never from the live master data, so a later change of the IBAN or the address
  -- cannot change a finalized invoice (GoBD: unchanged). Set only by app.finalize_invoice.
  ADD COLUMN seller_snapshot jsonb CHECK (jsonb_typeof(seller_snapshot) = 'object'),
  ADD CONSTRAINT invoices_snapshot_after_finalization
    CHECK ((status IN ('finalized', 'sent', 'cancelled')) = (seller_snapshot IS NOT NULL));

-- reviewed_by and reviewed_at come from the transaction context when the review is confirmed, never from a caller.
CREATE FUNCTION app.invoices_review_stamp() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF NEW.status = 'reviewed' AND OLD.status = 'in_review' THEN
    NEW.reviewed_by  := app.current_user_id();
    NEW.reviewed_at  := pg_catalog.now();
    NEW.review_round := OLD.review_round + 1;
  END IF;
  RETURN NEW;
END $$;

-- Named so that it runs before invoices_guard (triggers fire in name order).
CREATE TRIGGER invoices_a_review_stamp BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION app.invoices_review_stamp();

-- ---------------------------------------------------------------------------------------------------------------
-- The guard, extended: the review stamp and the snapshot are frozen with the rest of a finalized invoice, and the
-- content (draft, totals, type, customer) is locked from `reviewed` on until the invoice returns to review.
-- (CREATE OR REPLACE: same function, same trigger; only the two marked blocks are new.)
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.invoices_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
DECLARE
  frozen boolean := OLD.status IN ('finalized', 'sent', 'cancelled');
  -- NEW: validated, in validation, or waiting for a retry of the validation: the content is what is being checked.
  locked boolean := OLD.status IN ('reviewed', 'validated', 'validation_failed')
                    OR (OLD.status = 'failed' AND OLD.failed_origin = 'reviewed');
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF frozen THEN
      RAISE EXCEPTION 'invoice % is % and can never be deleted; issue a cancellation document (381) instead',
        OLD.id, OLD.status USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'the tenant and the id of an invoice never change' USING ERRCODE = '55000';
  END IF;

  IF (OLD.invoice_number IS NOT NULL AND NEW.invoice_number IS DISTINCT FROM OLD.invoice_number)
     OR (OLD.number_year IS NOT NULL AND NEW.number_year IS DISTINCT FROM OLD.number_year) THEN
    RAISE EXCEPTION 'invoice % already has the number %; it never changes', OLD.id, OLD.invoice_number
      USING ERRCODE = '55000';
  END IF;

  IF (frozen OR locked) AND (
       NEW.draft IS DISTINCT FROM OLD.draft
    OR NEW.document_type IS DISTINCT FROM OLD.document_type
    OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
    OR NEW.line_total IS DISTINCT FROM OLD.line_total
    OR NEW.allowance_total IS DISTINCT FROM OLD.allowance_total
    OR NEW.charge_total IS DISTINCT FROM OLD.charge_total
    OR NEW.tax_exclusive IS DISTINCT FROM OLD.tax_exclusive
    OR NEW.tax_total IS DISTINCT FROM OLD.tax_total
    OR NEW.tax_inclusive IS DISTINCT FROM OLD.tax_inclusive
    OR NEW.prepaid IS DISTINCT FROM OLD.prepaid
    OR NEW.rounding_amount IS DISTINCT FROM OLD.rounding_amount
    OR NEW.payable IS DISTINCT FROM OLD.payable
    OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
    IF frozen THEN
      RAISE EXCEPTION 'invoice % is % and its content can never change; issue a cancellation document (381) instead',
        OLD.id, OLD.status USING ERRCODE = '55000';
    END IF;
    RAISE EXCEPTION 'invoice % is % and its content changes only after it returns to review', OLD.id, OLD.status
      USING ERRCODE = '55000';
  END IF;

  -- NEW: the review stamp and the seller snapshot of a finalized invoice never change.
  IF frozen AND (
       NEW.seller_snapshot IS DISTINCT FROM OLD.seller_snapshot
    OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
    OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
    OR NEW.review_round IS DISTINCT FROM OLD.review_round) THEN
    RAISE EXCEPTION 'invoice % is % and its seller snapshot and review stamp never change', OLD.id, OLD.status
      USING ERRCODE = '55000';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT EXISTS (SELECT 1 FROM app.allowed_transitions() t
                    WHERE t.from_status = OLD.status AND t.to_status = NEW.status) THEN
      RAISE EXCEPTION 'illegal status change % -> % for invoice %', OLD.status, NEW.status, OLD.id
        USING ERRCODE = '55000';
    END IF;
    IF NEW.status = 'failed' AND NEW.failed_origin IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'failed_origin must be %, the state the invoice failed in', OLD.status USING ERRCODE = '55000';
    END IF;
    IF OLD.status = 'failed' AND NEW.status IS DISTINCT FROM OLD.failed_origin THEN
      RAISE EXCEPTION 'a retry must return to %, where the invoice failed', OLD.failed_origin USING ERRCODE = '55000';
    END IF;
    IF NEW.status = 'cancelled' AND NOT EXISTS (
         SELECT 1 FROM public.invoices c
          WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.cancelled_by_invoice_id
            AND c.document_type = '381' AND c.status IN ('finalized', 'sent')) THEN
      RAISE EXCEPTION 'cancelling invoice % needs a finalized cancellation document (381)', OLD.id
        USING ERRCODE = '55000';
    END IF;
  ELSIF NEW.failed_origin IS DISTINCT FROM OLD.failed_origin
     OR NEW.cancelled_by_invoice_id IS DISTINCT FROM OLD.cancelled_by_invoice_id THEN
    RAISE EXCEPTION 'failed_origin and cancelled_by_invoice_id change only together with the status'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Job types and the invoice named in a job
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE jobs DROP CONSTRAINT jobs_type_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_type_check
  CHECK (type IN ('noop', 'convert', 'extract', 'validate', 'render_artifacts'));

-- The invoiceId of the job whose lease the transaction claims, or NULL (twin of app.current_job_document_id).
CREATE FUNCTION app.current_job_invoice_id() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT CASE WHEN j.payload ->> 'invoiceId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (j.payload ->> 'invoiceId')::uuid END
      FROM public.jobs j
     WHERE j.id = app.current_job_id()
  $$;
REVOKE ALL ON FUNCTION app.current_job_invoice_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_job_invoice_id() TO durchschlag_worker, durchschlag_app;

-- Worker: the one invoice named in the job it holds (permissive policies are OR-ed with the intake ones of 0005).
CREATE POLICY invoices_worker_select_by_invoice ON invoices FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND id = app.current_job_invoice_id());
CREATE POLICY invoices_worker_update_by_invoice ON invoices FOR UPDATE TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND id = app.current_job_invoice_id())
  WITH CHECK (app.job_lease_held(tenant_id) AND id = app.current_job_invoice_id());

-- Moving to `failed` records the origin; the artifacts job sets artifacts_status. Never content.
GRANT UPDATE (failed_origin, artifacts_status) ON invoices TO durchschlag_worker;

-- The validation job builds the invoice with the CURRENT seller, so it reads the master data of its tenant, only
-- while its lease is held. (The render job does not: it reads only the snapshot of the invoice.)
CREATE POLICY tenant_master_data_worker_select ON tenant_master_data FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id));
GRANT SELECT ON tenant_master_data TO durchschlag_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- invoice_validations: what each validation of each review round found. Append-only.
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE invoice_validations (
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id                bigint GENERATED ALWAYS AS IDENTITY,
  invoice_id        uuid NOT NULL,
  round             integer NOT NULL CHECK (round >= 1),
  outcome           text NOT NULL CHECK (outcome IN ('passed', 'rejected')),
  -- Rule ids with the plain-German text (StampFinding shape); no invoice values.
  findings          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(findings) = 'array'),
  -- updated_at of the master data the validation used: finalize refuses when it has moved on since.
  master_updated_at timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, round),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id)
);

CREATE FUNCTION app.append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: rows are never changed or deleted', TG_TABLE_NAME USING ERRCODE = '55000';
END $$;

CREATE TRIGGER invoice_validations_append_only BEFORE UPDATE OR DELETE ON invoice_validations
  FOR EACH ROW EXECUTE FUNCTION app.append_only();

ALTER TABLE invoice_validations ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_validations FORCE ROW LEVEL SECURITY;
CREATE POLICY invoice_validations_select ON invoice_validations FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY invoice_validations_worker_select ON invoice_validations FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id));
CREATE POLICY invoice_validations_worker_insert ON invoice_validations FOR INSERT TO durchschlag_worker
  WITH CHECK (app.job_lease_held(tenant_id) AND invoice_id = app.current_job_invoice_id());

GRANT SELECT ON invoice_validations TO durchschlag_app, durchschlag_worker;
GRANT INSERT (tenant_id, invoice_id, round, outcome, findings, master_updated_at)
  ON invoice_validations TO durchschlag_worker;

REVOKE ALL ON FUNCTION app.invoices_review_stamp(), app.append_only() FROM PUBLIC;
