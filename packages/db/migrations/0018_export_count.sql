-- Export count (ADR-0018, found in the live run of session 7.4): app.request_export counted the archived FILES of the
-- selection, not its invoices. An XRechnung has a PDF and an XML, so one invoice was announced and audited as two,
-- and the limit of 500 invoices was reached at 250. The only change to the function of 0015 is
-- count(DISTINCT e.invoice_id). CREATE OR REPLACE keeps its owner and grants. The size still sums every file.
-- Audit entries already written keep their number: the log is append-only.

CREATE OR REPLACE FUNCTION app.request_export(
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

  SELECT pg_catalog.count(DISTINCT e.invoice_id)::integer,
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
