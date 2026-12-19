-- 0011: number ranges and the artifact archive (ADR-0017). Runs as durchschlag_migrator.
--   * two ranges per tenant: invoices (380, default prefix RE) and corrections (381, default prefix RK);
--     a counter per range and year; a prefix per range that may change only for years without numbers; a starting
--     number per range and year that may be set only until the first number of that range and year is issued;
--   * invoice_artifacts: the final XML and PDF of a finalized invoice, append-only, with sha256 and size.
-- app.finalize_invoice itself is replaced in 0012, together with the correction columns it needs.

-- ---------------------------------------------------------------------------------------------------------------
-- Counters per range (kind = the document type of the range)
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE invoice_counters
  ADD COLUMN kind text NOT NULL DEFAULT '380' CHECK (kind IN ('380', '381')),
  -- The latest issue date finalized in this range and year: numbers and dates must not run backwards.
  ADD COLUMN last_issue_date date;
ALTER TABLE invoice_counters ALTER COLUMN kind DROP DEFAULT;
ALTER TABLE invoice_counters DROP CONSTRAINT invoice_counters_pkey;
ALTER TABLE invoice_counters ADD PRIMARY KEY (tenant_id, kind, year);

-- ---------------------------------------------------------------------------------------------------------------
-- Prefixes: the effective prefix of a year is the latest row with valid_from_year <= year; none means the default
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE number_range_prefixes (
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('380', '381')),
  valid_from_year integer NOT NULL CHECK (valid_from_year BETWEEN 2000 AND 9999),
  prefix          text NOT NULL CHECK (prefix ~ '^[A-Z0-9]{1,8}$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind, valid_from_year)
);

CREATE TABLE number_range_starts (
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('380', '381')),
  year         integer NOT NULL CHECK (year BETWEEN 2000 AND 9999),
  first_number integer NOT NULL CHECK (first_number BETWEEN 1 AND 99999999),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind, year)
);

CREATE TRIGGER number_range_prefixes_touch BEFORE UPDATE ON number_range_prefixes
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER number_range_starts_touch BEFORE UPDATE ON number_range_starts
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE number_range_prefixes ENABLE ROW LEVEL SECURITY;
ALTER TABLE number_range_prefixes FORCE ROW LEVEL SECURITY;
ALTER TABLE number_range_starts   ENABLE ROW LEVEL SECURITY;
ALTER TABLE number_range_starts   FORCE ROW LEVEL SECURITY;
-- Every role reads; nobody writes directly: the two setter functions below are the only way (they check the locks).
CREATE POLICY number_range_prefixes_select ON number_range_prefixes FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY number_range_starts_select ON number_range_starts FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
GRANT SELECT ON number_range_prefixes, number_range_starts TO durchschlag_app;

-- The prefix of a range in a year (internal; callers pass the tenant).
CREATE FUNCTION app.range_prefix(p_tenant uuid, p_kind text, p_year integer) RETURNS text
  LANGUAGE sql STABLE SET search_path = ''
  AS $$
    SELECT COALESCE(
      (SELECT r.prefix FROM public.number_range_prefixes r
        WHERE r.tenant_id = p_tenant AND r.kind = p_kind AND r.valid_from_year <= p_year
        ORDER BY r.valid_from_year DESC LIMIT 1),
      CASE p_kind WHEN '380' THEN 'RE' ELSE 'RK' END)
  $$;

-- One lock per tenant and range: finalizing, changing a prefix and changing a start number all take it, so a
-- change can never slip between "no number yet" and "the first number".
CREATE FUNCTION app.lock_range(p_tenant uuid, p_kind text) RETURNS void
  LANGUAGE sql SET search_path = ''
  AS $$ SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('range:' || p_tenant::text || ':' || p_kind, 0)) $$;

-- Sets the prefix of a range from a year on. Owner only. Refused when any number of that range exists in that year
-- or a later one (the counter row exists), and when it would make the two ranges share a prefix in any year.
-- Returns 'ok' or a refusal code: 'numbers_exist', 'same_prefix'.
CREATE FUNCTION app.set_range_prefix(p_kind text, p_from_year integer, p_prefix text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_year   integer;
BEGIN
  IF v_tenant IS NULL OR NOT app.is_owner(v_tenant) THEN
    RAISE EXCEPTION 'only an owner may change number ranges' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('380', '381') OR p_prefix IS NULL OR p_prefix !~ '^[A-Z0-9]{1,8}$'
     OR p_from_year IS NULL OR p_from_year NOT BETWEEN 2000 AND 9999 THEN
    RAISE EXCEPTION 'invalid number range settings' USING ERRCODE = '22023';
  END IF;
  -- Always in the same order, so two owners changing the two ranges at once cannot deadlock.
  PERFORM app.lock_range(v_tenant, '380');
  PERFORM app.lock_range(v_tenant, '381');

  IF EXISTS (SELECT 1 FROM public.invoice_counters c
              WHERE c.tenant_id = v_tenant AND c.kind = p_kind AND c.year >= p_from_year) THEN
    RETURN 'numbers_exist';
  END IF;

  INSERT INTO public.number_range_prefixes AS r (tenant_id, kind, valid_from_year, prefix)
  VALUES (v_tenant, p_kind, p_from_year, p_prefix)
  ON CONFLICT (tenant_id, kind, valid_from_year) DO UPDATE SET prefix = EXCLUDED.prefix;

  -- The two ranges must differ in every year from here on: check the years at which either prefix starts.
  FOR v_year IN
    SELECT DISTINCT y FROM (
      SELECT p_from_year AS y
      UNION SELECT r.valid_from_year FROM public.number_range_prefixes r
             WHERE r.tenant_id = v_tenant AND r.valid_from_year >= p_from_year
    ) years
  LOOP
    IF app.range_prefix(v_tenant, '380', v_year) = app.range_prefix(v_tenant, '381', v_year) THEN
      RAISE EXCEPTION 'same_prefix' USING ERRCODE = '55000';
    END IF;
  END LOOP;
  RETURN 'ok';
EXCEPTION WHEN SQLSTATE '55000' THEN
  IF SQLERRM = 'same_prefix' THEN RETURN 'same_prefix'; END IF;
  RAISE;
END $$;

-- Sets the first number of a range in a year. Owner only. Refused once a number of that range and year exists.
-- Returns 'ok' or 'numbers_exist'.
CREATE FUNCTION app.set_range_start(p_kind text, p_year integer, p_first integer) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR NOT app.is_owner(v_tenant) THEN
    RAISE EXCEPTION 'only an owner may change number ranges' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('380', '381') OR p_year IS NULL OR p_year NOT BETWEEN 2000 AND 9999
     OR p_first IS NULL OR p_first NOT BETWEEN 1 AND 99999999 THEN
    RAISE EXCEPTION 'invalid number range settings' USING ERRCODE = '22023';
  END IF;
  PERFORM app.lock_range(v_tenant, p_kind);
  IF EXISTS (SELECT 1 FROM public.invoice_counters c
              WHERE c.tenant_id = v_tenant AND c.kind = p_kind AND c.year = p_year) THEN
    RETURN 'numbers_exist';
  END IF;
  INSERT INTO public.number_range_starts (tenant_id, kind, year, first_number)
  VALUES (v_tenant, p_kind, p_year, p_first)
  ON CONFLICT (tenant_id, kind, year) DO UPDATE SET first_number = EXCLUDED.first_number;
  RETURN 'ok';
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- The archive: final XML and PDF of a finalized invoice. Append-only; content addressed.
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE invoice_artifacts (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  invoice_id  uuid NOT NULL,
  -- xml: the XRechnung (CII). pdf: the ZUGFeRD PDF/A-3 with the EN 16931 CII embedded.
  kind        text NOT NULL CHECK (kind IN ('xml', 'pdf')),
  format      text NOT NULL CHECK (format IN ('xrechnung', 'zugferd')),
  sha256      text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes  bigint NOT NULL CHECK (size_bytes > 0),
  storage_key text NOT NULL CHECK (
                length(storage_key) BETWEEN 1 AND 500
                AND starts_with(storage_key, tenant_id::text || '/')
                AND storage_key !~ '[[:cntrl:]\\]'
                AND storage_key !~ '(^|/)\.\.?(/|$)'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, kind),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id),
  CONSTRAINT invoice_artifacts_kind_format CHECK ((kind = 'xml') = (format = 'xrechnung'))
);

CREATE TRIGGER invoice_artifacts_append_only BEFORE UPDATE OR DELETE ON invoice_artifacts
  FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- Artifacts exist only for finalized invoices.
CREATE FUNCTION app.invoice_artifacts_check() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.invoices i
                  WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.invoice_id
                    AND i.status IN ('finalized', 'sent', 'cancelled')) THEN
    RAISE EXCEPTION 'artifacts belong to finalized invoices only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_artifacts_check BEFORE INSERT ON invoice_artifacts
  FOR EACH ROW EXECUTE FUNCTION app.invoice_artifacts_check();

ALTER TABLE invoice_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_artifacts FORCE ROW LEVEL SECURITY;
CREATE POLICY invoice_artifacts_select ON invoice_artifacts FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY invoice_artifacts_worker_select ON invoice_artifacts FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND invoice_id = app.current_job_invoice_id());
CREATE POLICY invoice_artifacts_worker_insert ON invoice_artifacts FOR INSERT TO durchschlag_worker
  WITH CHECK (app.job_lease_held(tenant_id) AND invoice_id = app.current_job_invoice_id());

GRANT SELECT ON invoice_artifacts TO durchschlag_app, durchschlag_worker;
GRANT INSERT (tenant_id, invoice_id, kind, format, sha256, size_bytes, storage_key)
  ON invoice_artifacts TO durchschlag_worker;

-- artifacts_status: pending -> ready | failed, failed -> pending (retry). `ready` is final and needs both files.
CREATE FUNCTION app.invoices_artifacts_status_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF NEW.artifacts_status IS NOT DISTINCT FROM OLD.artifacts_status THEN
    RETURN NEW;
  END IF;
  IF OLD.artifacts_status IS NULL THEN
    RETURN NEW; -- set by app.finalize_invoice together with the status
  END IF;
  IF OLD.artifacts_status = 'ready' THEN
    RAISE EXCEPTION 'artifacts of invoice % are ready and never change', OLD.id USING ERRCODE = '55000';
  END IF;
  IF OLD.artifacts_status = 'failed' AND NEW.artifacts_status <> 'pending' THEN
    RAISE EXCEPTION 'failed artifacts can only be retried' USING ERRCODE = '55000';
  END IF;
  IF NEW.artifacts_status = 'ready' AND (
       SELECT pg_catalog.count(*) FROM public.invoice_artifacts a
        WHERE a.tenant_id = OLD.tenant_id AND a.invoice_id = OLD.id) <> 2 THEN
    RAISE EXCEPTION 'artifacts of invoice % are ready only with both files stored', OLD.id USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_artifacts_status_guard BEFORE UPDATE OF artifacts_status ON invoices
  FOR EACH ROW EXECUTE FUNCTION app.invoices_artifacts_status_guard();

REVOKE ALL ON FUNCTION app.range_prefix(uuid, text, integer), app.lock_range(uuid, text),
                       app.set_range_prefix(text, integer, text), app.set_range_start(text, integer, integer),
                       app.invoice_artifacts_check(), app.invoices_artifacts_status_guard()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.range_prefix(uuid, text, integer), app.set_range_prefix(text, integer, text),
                          app.set_range_start(text, integer, integer)
  TO durchschlag_app;
