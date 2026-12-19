-- 0015: invoice list, dashboard, exports, duplicate detection, template delete, storage cleanup (ADR-0018).
-- Runs as durchschlag_migrator.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------------------------------------------------------------------------------------------------------------
-- List columns: sort_date (a real date, so it can be indexed) and printed_number (duplicate detection only).
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE invoices
  ADD COLUMN sort_date date,
  ADD COLUMN printed_number text CHECK (
    printed_number IS NULL
    OR (length(btrim(printed_number)) BETWEEN 1 AND 100 AND printed_number !~ '[[:cntrl:]]')
  );

CREATE FUNCTION app.invoice_sort_date(p_draft jsonb, p_created timestamptz) RETURNS date
  LANGUAGE plpgsql STABLE SET search_path = ''
  AS $$
DECLARE
  v_issue text;
BEGIN
  v_issue := p_draft ->> 'issueDate';
  IF v_issue IS NOT NULL AND v_issue ~ '^\d{4}-\d{2}-\d{2}$' THEN
    BEGIN
      RETURN v_issue::date;
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      NULL;
    END;
  END IF;
  RETURN (p_created AT TIME ZONE 'Europe/Berlin')::date;
END $$;

CREATE FUNCTION app.invoices_sort_date() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  NEW.sort_date := app.invoice_sort_date(NEW.draft, NEW.created_at);
  RETURN NEW;
END $$;

CREATE TRIGGER invoices_d_sort_date BEFORE INSERT OR UPDATE OF draft, created_at ON invoices
  FOR EACH ROW EXECUTE FUNCTION app.invoices_sort_date();

UPDATE invoices SET sort_date = app.invoice_sort_date(draft, created_at);
-- The deferred number check queues an event per updated row; ALTER TABLE refuses to run while those are pending.
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE invoices ALTER COLUMN sort_date SET NOT NULL;

-- printed_number is set during extraction and never becomes BT-1. Locked with the rest of the content from reviewed.
CREATE FUNCTION app.invoices_printed_number_fixed() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF NEW.printed_number IS DISTINCT FROM OLD.printed_number AND (
       OLD.status IN ('reviewed', 'validated', 'validation_failed', 'finalized', 'sent', 'cancelled')
       OR (OLD.status = 'failed' AND OLD.failed_origin = 'reviewed')) THEN
    RAISE EXCEPTION 'the printed number of invoice % changes only while it is in review', OLD.id
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_e_printed_number_fixed BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION app.invoices_printed_number_fixed();

GRANT UPDATE (printed_number) ON invoices TO durchschlag_worker;

CREATE INDEX invoices_tenant_sort_date_id_idx ON invoices (tenant_id, sort_date DESC, id DESC);
CREATE INDEX invoices_tenant_number_id_idx ON invoices (tenant_id, invoice_number, id);
CREATE INDEX invoices_tenant_total_id_idx ON invoices (tenant_id, tax_inclusive, id);
CREATE INDEX invoices_tenant_status_sort_idx ON invoices (tenant_id, status, sort_date DESC, id DESC);
CREATE INDEX invoices_tenant_type_sort_idx ON invoices (tenant_id, document_type, sort_date DESC, id DESC);
CREATE INDEX invoices_tenant_format_sort_idx ON invoices (tenant_id, with_xrechnung, sort_date DESC, id DESC);
CREATE INDEX invoices_buyer_name_trgm_idx ON invoices USING gin ((draft -> 'buyer' ->> 'name') gin_trgm_ops);
CREATE INDEX invoices_number_trgm_idx ON invoices USING gin (invoice_number gin_trgm_ops);
CREATE INDEX invoices_printed_number_idx ON invoices (tenant_id, printed_number) WHERE printed_number IS NOT NULL;
CREATE INDEX invoices_dup_gross_idx ON invoices (tenant_id, tax_inclusive, sort_date)
  WHERE tax_inclusive IS NOT NULL;

-- ---------------------------------------------------------------------------------------------------------------
-- Templates: owners and members may delete a learned layout.
-- ---------------------------------------------------------------------------------------------------------------

CREATE POLICY templates_delete ON templates FOR DELETE TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));
GRANT DELETE ON templates TO durchschlag_app;

-- ---------------------------------------------------------------------------------------------------------------
-- Job type `export`
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE jobs DROP CONSTRAINT jobs_type_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_type_check
  CHECK (type IN ('noop', 'convert', 'extract', 'validate', 'render_artifacts', 'export'));

CREATE FUNCTION app.current_job_type() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$ SELECT j.type FROM public.jobs j WHERE j.id = app.current_job_id() $$;

CREATE FUNCTION app.current_job_export_id() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT CASE WHEN j.payload ->> 'exportId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (j.payload ->> 'exportId')::uuid END
      FROM public.jobs j
     WHERE j.id = app.current_job_id()
  $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Exports
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE exports (
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('gobd', 'csv')),
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  from_date       date,
  to_date         date,
  invoice_count   integer NOT NULL DEFAULT 0 CHECK (invoice_count >= 0),
  size_bytes      bigint CHECK (size_bytes IS NULL OR size_bytes > 0),
  sha256          text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  storage_key     text CHECK (
                    storage_key IS NULL OR (
                      length(storage_key) BETWEEN 1 AND 500
                      AND starts_with(storage_key, tenant_id::text || '/')
                      AND storage_key !~ '[[:cntrl:]\\]'
                      AND storage_key !~ '(^|/)\.\.?(/|$)')),
  last_error      text CHECK (last_error IS NULL OR length(last_error) <= 80),
  audit_head_hash text CHECK (audit_head_hash IS NULL OR audit_head_hash ~ '^[0-9a-f]{64}$'),
  created_by      uuid DEFAULT app.current_user_id(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE export_invoices (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  export_id  uuid NOT NULL,
  invoice_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, export_id, invoice_id),
  FOREIGN KEY (tenant_id, export_id) REFERENCES exports (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id)
);

CREATE TRIGGER exports_touch BEFORE UPDATE ON exports
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE exports         ENABLE ROW LEVEL SECURITY;
ALTER TABLE exports         FORCE ROW LEVEL SECURITY;
ALTER TABLE export_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE export_invoices FORCE ROW LEVEL SECURITY;

CREATE POLICY exports_select ON exports FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY export_invoices_select ON export_invoices FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));

CREATE POLICY exports_worker_select ON exports FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND id = app.current_job_export_id());
CREATE POLICY exports_worker_update ON exports FOR UPDATE TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND id = app.current_job_export_id())
  WITH CHECK (app.job_lease_held(tenant_id) AND id = app.current_job_export_id());
CREATE POLICY export_invoices_worker_select ON export_invoices FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND export_id = app.current_job_export_id());

CREATE POLICY invoices_worker_select_export ON invoices FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND app.current_job_type() = 'export');
CREATE POLICY invoice_artifacts_worker_select_export ON invoice_artifacts FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND app.current_job_type() = 'export');

GRANT SELECT ON exports, export_invoices TO durchschlag_app, durchschlag_worker;
GRANT UPDATE (status, invoice_count, size_bytes, sha256, storage_key, last_error, audit_head_hash)
  ON exports TO durchschlag_worker;

-- The export job records the current audit head in the ZIP (ADR-0018).
CREATE POLICY audit_log_worker_select_export ON audit_log FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND app.current_job_type() = 'export');
GRANT SELECT ON audit_log TO durchschlag_worker;
GRANT EXECUTE ON FUNCTION app.audit_head() TO durchschlag_worker;

-- Size caps: 500 invoices, 200 MiB of archived files.
CREATE FUNCTION app.request_export(
  p_kind text,
  p_from date,
  p_to date,
  p_ids uuid[]
) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_id     uuid;
  v_count  integer;
  v_bytes  bigint;
  v_job    uuid;
BEGIN
  IF v_tenant IS NULL OR NOT app.can_read(v_tenant) THEN
    RAISE EXCEPTION 'not allowed to export invoices of this tenant' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('gobd', 'csv') THEN
    RAISE EXCEPTION 'invalid export kind' USING ERRCODE = '22023';
  END IF;
  IF (p_ids IS NULL OR pg_catalog.cardinality(p_ids) = 0) AND (p_from IS NULL OR p_to IS NULL) THEN
    RAISE EXCEPTION 'an export needs a date range or a selection' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'invalid export date range' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.exports (tenant_id, kind, from_date, to_date)
  VALUES (v_tenant, p_kind, p_from, p_to)
  RETURNING id INTO v_id;

  INSERT INTO public.export_invoices (tenant_id, export_id, invoice_id)
  SELECT v_tenant, v_id, i.id
    FROM public.invoices i
   WHERE i.tenant_id = v_tenant
     AND i.status IN ('finalized', 'sent', 'cancelled')
     AND i.artifacts_status = 'ready'
     AND (
       (p_ids IS NOT NULL AND pg_catalog.cardinality(p_ids) > 0 AND i.id = ANY (p_ids))
       OR ((p_ids IS NULL OR pg_catalog.cardinality(p_ids) = 0)
           AND i.sort_date >= p_from AND i.sort_date <= p_to)
     );

  SELECT pg_catalog.count(*)::integer,
         COALESCE(pg_catalog.sum(a.size_bytes), 0)
    INTO v_count, v_bytes
    FROM public.export_invoices e
    JOIN public.invoice_artifacts a
      ON a.tenant_id = e.tenant_id AND a.invoice_id = e.invoice_id
   WHERE e.tenant_id = v_tenant AND e.export_id = v_id;

  IF v_count = 0 THEN
    RAISE EXCEPTION 'export_refused:empty' USING ERRCODE = '55000';
  END IF;
  IF v_count > 500 OR v_bytes > 209715200 THEN
    RAISE EXCEPTION 'export_refused:too_large' USING ERRCODE = '55000';
  END IF;

  UPDATE public.exports SET invoice_count = v_count WHERE tenant_id = v_tenant AND id = v_id;

  INSERT INTO public.jobs (tenant_id, type, dedupe_key, payload, max_attempts)
  VALUES (v_tenant, 'export', 'export:' || v_id::text,
          pg_catalog.jsonb_build_object('exportId', v_id), 3)
  RETURNING id INTO v_job;

  PERFORM app.audit_append(v_tenant, 'export.created', 'export', v_id,
    pg_catalog.jsonb_build_object('kind', p_kind, 'count', v_count::text));
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Audit: export as a target; download of an export
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE audit_log DROP CONSTRAINT audit_log_target_type_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_target_type_check
  CHECK (target_type IN ('invoice', 'artifact', 'user', 'tenant', 'range', 'export'));

CREATE FUNCTION app.audit_export_download(p_export uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_kind   text;
BEGIN
  IF v_tenant IS NULL OR NOT app.can_read(v_tenant) THEN
    RETURN false;
  END IF;
  SELECT e.kind INTO v_kind FROM public.exports e
   WHERE e.tenant_id = v_tenant AND e.id = p_export AND e.status = 'ready';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM app.audit_append(v_tenant, 'export.downloaded', 'export', p_export,
                           pg_catalog.jsonb_build_object('kind', v_kind));
  RETURN true;
END $$;

CREATE FUNCTION app.audit_export_failed(p_export uuid, p_code text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR p_code IS NULL OR p_code !~ '^[a-z][a-z0-9_]{0,39}$' THEN
    RETURN false;
  END IF;
  IF NOT app.job_lease_held(v_tenant) OR app.current_job_export_id() IS DISTINCT FROM p_export THEN
    RETURN false;
  END IF;
  PERFORM app.audit_append(v_tenant, 'export.failed', 'export', p_export,
                           pg_catalog.jsonb_build_object('code', p_code));
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Storage cleanup: is this key still referenced?
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.storage_key_referenced(p_key text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.documents d WHERE d.storage_key = p_key)
        OR EXISTS (SELECT 1 FROM public.documents d WHERE d.storage_key || '.pdf' = p_key)
        OR EXISTS (SELECT 1 FROM public.invoice_artifacts a WHERE a.storage_key = p_key)
        OR EXISTS (SELECT 1 FROM public.exports e WHERE e.storage_key = p_key)
  $$;

REVOKE ALL ON FUNCTION app.invoice_sort_date(jsonb, timestamptz), app.invoices_sort_date(),
                       app.invoices_printed_number_fixed(), app.current_job_type(),
                       app.current_job_export_id(), app.request_export(text, date, date, uuid[]),
                       app.audit_export_download(uuid), app.audit_export_failed(uuid, text),
                       app.storage_key_referenced(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoice_sort_date(jsonb, timestamptz),
                          app.invoices_sort_date(),
                          app.invoices_printed_number_fixed(),
                          app.request_export(text, date, date, uuid[]),
                          app.audit_export_download(uuid)
  TO durchschlag_app;
GRANT EXECUTE ON FUNCTION app.invoice_sort_date(jsonb, timestamptz),
                          app.invoices_sort_date(),
                          app.invoices_printed_number_fixed()
  TO durchschlag_worker;
GRANT EXECUTE ON FUNCTION app.current_job_type(), app.current_job_export_id(),
                          app.audit_export_failed(uuid, text), app.storage_key_referenced(text)
  TO durchschlag_worker;
GRANT EXECUTE ON FUNCTION app.current_job_type(), app.current_job_export_id() TO durchschlag_app;

-- The export job has a lease, not a user session. The head is still the current tenant's.
CREATE OR REPLACE FUNCTION app.audit_head() RETURNS TABLE (seq bigint, hash text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT h.seq, h.hash FROM public.audit_heads h
     WHERE h.tenant_id = app.current_tenant_id()
       AND (
         app.can_read(h.tenant_id)
         OR (app.job_lease_held(h.tenant_id) AND app.current_job_type() = 'export')
       )
  $$;
REVOKE ALL ON FUNCTION app.audit_head() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.audit_head() TO durchschlag_app, durchschlag_worker;
