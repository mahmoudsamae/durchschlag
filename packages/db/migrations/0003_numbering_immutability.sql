-- 0003: invoice numbering at finalization (ADR-0005), immutability of finalized invoices (security T4),
-- the core state machine enforced in the database, and updated_at on every table. Runs as durchschlag_migrator.

-- ---------------------------------------------------------------------------------------------------------------
-- New columns and constraints
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE tenants     ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE memberships ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE customers   ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE invoices
  -- The customer record this invoice was written for (the buyer as printed stays in the draft).
  ADD COLUMN customer_id uuid,
  -- XML and PDF are generated AFTER the finalizing transaction commits; a job completes pending artifacts.
  -- A column instead of a new state: the core state machine is frozen (ADR-0007).
  ADD COLUMN artifacts_status text CHECK (artifacts_status IN ('pending', 'ready', 'failed')),
  -- The cancellation document (381) that cancels this invoice. Corrections never edit a finalized invoice.
  ADD COLUMN cancelled_by_invoice_id uuid,
  ADD CONSTRAINT invoices_customer_fk FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  ADD CONSTRAINT invoices_cancelled_by_fk
    FOREIGN KEY (tenant_id, cancelled_by_invoice_id) REFERENCES invoices (tenant_id, id),
  ADD CONSTRAINT invoices_number_unique UNIQUE (tenant_id, invoice_number),
  ADD CONSTRAINT invoices_artifacts_after_finalization
    CHECK ((status IN ('finalized', 'sent', 'cancelled')) = (artifacts_status IS NOT NULL)),
  ADD CONSTRAINT invoices_cancelled_has_reference
    CHECK ((status = 'cancelled') = (cancelled_by_invoice_id IS NOT NULL)),
  ADD CONSTRAINT invoices_not_cancelled_by_itself CHECK (cancelled_by_invoice_id <> id);

-- One row per tenant and year. Written only by app.finalize_invoice (the app role has SELECT only).
CREATE TABLE invoice_counters (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  year        integer NOT NULL CHECK (year BETWEEN 2000 AND 9999),
  last_number integer NOT NULL CHECK (last_number >= 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, year)
);

ALTER TABLE invoice_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY invoice_counters_select ON invoice_counters FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
GRANT SELECT ON invoice_counters TO durchschlag_app;

-- ---------------------------------------------------------------------------------------------------------------
-- Column privileges of the app role on invoices: it may never write the number, the tenant, or the id.
-- ---------------------------------------------------------------------------------------------------------------

REVOKE INSERT, UPDATE ON invoices FROM durchschlag_app;
GRANT INSERT (tenant_id, id, document_type, draft, customer_id) ON invoices TO durchschlag_app;
GRANT UPDATE (status, failed_origin, draft, document_type, customer_id, line_total, allowance_total, charge_total,
              tax_exclusive, tax_total, tax_inclusive, prepaid, rounding_amount, payable, artifacts_status,
              cancelled_by_invoice_id)
  ON invoices TO durchschlag_app;

-- ---------------------------------------------------------------------------------------------------------------
-- updated_at on every table
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.touch_updated_at() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$ BEGIN NEW.updated_at := pg_catalog.now(); RETURN NEW; END $$;

CREATE TRIGGER tenants_touch          BEFORE UPDATE ON tenants          FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER memberships_touch      BEFORE UPDATE ON memberships      FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER customers_touch        BEFORE UPDATE ON customers        FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER invoices_touch         BEFORE UPDATE ON invoices         FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER invoice_counters_touch BEFORE UPDATE ON invoice_counters FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- ---------------------------------------------------------------------------------------------------------------
-- The core state machine (packages/core TRANSITIONS), enforced on every status change. A test compares both.
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.allowed_transitions() RETURNS TABLE (from_status text, to_status text)
  LANGUAGE sql IMMUTABLE SET search_path = ''
  AS $$
    VALUES ('uploaded', 'extracting'), ('extracting', 'extracted'), ('extracting', 'failed'),
           ('extracted', 'in_review'), ('in_review', 'reviewed'), ('reviewed', 'validated'),
           ('reviewed', 'validation_failed'), ('reviewed', 'failed'), ('validation_failed', 'in_review'),
           ('failed', 'extracting'), ('failed', 'reviewed'), ('validated', 'finalized'),
           ('finalized', 'sent'), ('finalized', 'cancelled'), ('sent', 'cancelled')
  $$;

-- Guard of every UPDATE and DELETE on invoices (SQLSTATE 55000 = object_not_in_prerequisite_state).
-- Binds every role, including the owner: only disabling the trigger (superuser or owner, visible in the
-- migration history) could bypass it.
CREATE FUNCTION app.invoices_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
DECLARE
  frozen boolean := OLD.status IN ('finalized', 'sent', 'cancelled');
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

  -- Once assigned, the number and its year never change. Assigning them (NULL -> value) is the job of
  -- app.finalize_invoice; the app role has no privilege on these columns.
  IF (OLD.invoice_number IS NOT NULL AND NEW.invoice_number IS DISTINCT FROM OLD.invoice_number)
     OR (OLD.number_year IS NOT NULL AND NEW.number_year IS DISTINCT FROM OLD.number_year) THEN
    RAISE EXCEPTION 'invoice % already has the number %; it never changes', OLD.id, OLD.invoice_number
      USING ERRCODE = '55000';
  END IF;

  IF frozen AND (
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
    RAISE EXCEPTION 'invoice % is % and its content can never change; issue a cancellation document (381) instead',
      OLD.id, OLD.status USING ERRCODE = '55000';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT EXISTS (SELECT 1 FROM app.allowed_transitions() t
                    WHERE t.from_status = OLD.status AND t.to_status = NEW.status) THEN
      RAISE EXCEPTION 'illegal status change % -> % for invoice %', OLD.status, NEW.status, OLD.id
        USING ERRCODE = '55000';
    END IF;
    -- Entering failed records where it failed; leaving failed may only go back there (retry).
    IF NEW.status = 'failed' AND NEW.failed_origin IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'failed_origin must be %, the state the invoice failed in', OLD.status USING ERRCODE = '55000';
    END IF;
    IF OLD.status = 'failed' AND NEW.status IS DISTINCT FROM OLD.failed_origin THEN
      RAISE EXCEPTION 'a retry must return to %, where the invoice failed', OLD.failed_origin USING ERRCODE = '55000';
    END IF;
    -- Cancelling needs a finalized cancellation document (381) of the same tenant (the foreign key ensures the
    -- tenant; this checks the type and the state).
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

CREATE TRIGGER invoices_guard BEFORE UPDATE OR DELETE ON invoices
  FOR EACH ROW EXECUTE FUNCTION app.invoices_guard();

-- At commit, every finalized (or later) invoice must carry a number. Deferred, because app.finalize_invoice
-- writes the status first and the number after it. Reads the row as it is at commit time, not as it was when the
-- event fired. Together with the missing column privileges, this means only app.finalize_invoice can finalize.
CREATE FUNCTION app.invoices_require_number() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.invoices i
              WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.id
                AND i.status IN ('finalized', 'sent', 'cancelled')
                AND (i.invoice_number IS NULL OR i.number_year IS NULL)) THEN
    RAISE EXCEPTION 'invoice % is finalized without a number; use app.finalize_invoice', NEW.id
      USING ERRCODE = '55000';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER invoices_require_number AFTER INSERT OR UPDATE ON invoices
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.invoices_require_number();

-- ---------------------------------------------------------------------------------------------------------------
-- Numbering (ADR-0005)
-- ---------------------------------------------------------------------------------------------------------------

-- Finalizes a validated invoice of the CURRENT tenant and returns its number, e.g. RE-2026-0001.
-- Returns NULL when the invoice is not (or no longer) validated: then no number is taken (idempotent retries).
-- One transaction, in this order:
--   1. conditional status update validated -> finalized; it also locks the invoice row, so concurrent calls for
--      the same invoice wait, then find it finalized and return NULL;
--   2. counter + 1 with INSERT ... ON CONFLICT DO UPDATE ... RETURNING; the row lock serializes concurrent
--      finalizations of one tenant and year;
--   3. the number is written.
-- A rollback anywhere undoes all three: no gap. The year is the year of the issue date in the draft.
-- SECURITY DEFINER, because the app role may not write invoice_counters. It therefore runs without RLS and checks
-- the tenant and the permission itself.
CREATE FUNCTION app.finalize_invoice(p_invoice uuid) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_year   integer;
  v_number integer;
  v_text   text;
BEGIN
  IF v_tenant IS NULL OR NOT app.can_write(v_tenant) THEN
    RAISE EXCEPTION 'not allowed to finalize invoices of this tenant' USING ERRCODE = '42501';
  END IF;

  UPDATE public.invoices
     SET status = 'finalized', artifacts_status = 'pending'
   WHERE tenant_id = v_tenant AND id = p_invoice AND status = 'validated'
  RETURNING pg_catalog.date_part('year', (draft ->> 'issueDate')::date)::integer INTO v_year;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.invoice_counters AS c (tenant_id, year, last_number)
  VALUES (v_tenant, v_year, 1)
  ON CONFLICT (tenant_id, year) DO UPDATE SET last_number = c.last_number + 1
  RETURNING c.last_number INTO v_number;

  -- Four digits; from 10000 on the number simply gets longer (lpad would truncate it).
  v_text := 'RE-' || v_year::text || '-' ||
            CASE WHEN v_number < 10000 THEN pg_catalog.lpad(v_number::text, 4, '0') ELSE v_number::text END;

  UPDATE public.invoices SET invoice_number = v_text, number_year = v_year
   WHERE tenant_id = v_tenant AND id = p_invoice;
  RETURN v_text;
END $$;

REVOKE ALL ON FUNCTION app.finalize_invoice(uuid), app.allowed_transitions(), app.touch_updated_at(),
                       app.invoices_guard(), app.invoices_require_number() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.finalize_invoice(uuid), app.allowed_transitions() TO durchschlag_app;
