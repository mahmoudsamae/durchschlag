-- 0006: deterministic extraction (ADR-0014). Runs as durchschlag_migrator.
--
-- 1. The job type `extract` (follows `convert`).
-- 2. templates: learned layouts, one per tenant and fingerprint. Saved only when a person confirms a review.
-- 3. extractions: append-only record of every extraction of a document (tier, result, provenance, timings).
-- 4. app.enqueue_extract(): the one way the worker may create a job. Only `extract`, only for the document of the
--    convert job it holds, idempotent.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Job types: exactly JOB_TYPES of packages/core (a test compares both lists).
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE jobs DROP CONSTRAINT jobs_type_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_type_check CHECK (type IN ('noop', 'convert', 'extract'));

-- ---------------------------------------------------------------------------------------------------------------
-- 2. templates. The mapping holds locators (labels and header names), never values; packages/ai validates it with
--    TemplateMappingSchema on write and on read. A second confirmation of the same layout replaces the mapping.
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE templates (
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  fingerprint    text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  mapping        jsonb NOT NULL CHECK (jsonb_typeof(mapping) = 'object' AND octet_length(mapping::text) <= 16384),
  engine_version text NOT NULL CHECK (length(engine_version) BETWEEN 1 AND 50),
  created_by     uuid DEFAULT app.current_user_id(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, fingerprint)
);

CREATE TRIGGER templates_touch BEFORE UPDATE ON templates FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- ---------------------------------------------------------------------------------------------------------------
-- 3. extractions. Append-only: nobody at runtime may update or delete a row (no grant), and an UPDATE is refused
--    by a trigger even for the owner. Deleting the tenant still cascades.
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE extractions (
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  document_id    uuid NOT NULL,
  tier           text NOT NULL CHECK (tier IN ('cache', 'template', 'rules', 'manual')),
  -- ExtractionResult and ExtractionProvenance of packages/core, validated in code before every write and read.
  result         jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  provenance     jsonb NOT NULL CHECK (jsonb_typeof(provenance) = 'object'),
  -- The text model the result was read from (bounded by TEXT_MODEL_LIMITS). Needed to learn a template when the
  -- review is confirmed. The same tenant data as the stored document, under the same row level security.
  text_model     jsonb CHECK (text_model IS NULL OR jsonb_typeof(text_model) = 'object'),
  engine_version text NOT NULL CHECK (length(engine_version) BETWEEN 1 AND 50),
  template_id    uuid,
  duration_ms    integer NOT NULL CHECK (duration_ms >= 0),
  -- Per stage, in milliseconds: {"read": 12, "rules": 3, ...}. Numbers only, no content.
  timings        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(timings) = 'object'
                   AND octet_length(timings::text) <= 1024),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES templates (tenant_id, id) ON DELETE SET NULL (template_id)
);

CREATE INDEX extractions_document_idx ON extractions (tenant_id, document_id, created_at DESC);

CREATE FUNCTION app.extractions_append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
  BEGIN
    -- The only update allowed is the one ON DELETE SET NULL makes when a template is deleted.
    IF NEW.template_id IS NULL AND OLD.template_id IS NOT NULL
       AND (to_jsonb(NEW) - 'template_id') = (to_jsonb(OLD) - 'template_id') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'extractions are append-only' USING ERRCODE = '42501';
  END
  $$;
CREATE TRIGGER extractions_append_only BEFORE UPDATE ON extractions
  FOR EACH ROW EXECUTE FUNCTION app.extractions_append_only();

-- ---------------------------------------------------------------------------------------------------------------
-- Row level security: enabled and forced, like every table.
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE templates   ENABLE ROW LEVEL SECURITY;
ALTER TABLE templates   FORCE ROW LEVEL SECURITY;
ALTER TABLE extractions ENABLE ROW LEVEL SECURITY;
ALTER TABLE extractions FORCE ROW LEVEL SECURITY;

-- App role: everyone of the tenant reads; owners and members save templates (on review confirmation).
CREATE POLICY templates_select ON templates FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY templates_insert ON templates FOR INSERT TO durchschlag_app
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));
CREATE POLICY templates_update ON templates FOR UPDATE TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));
CREATE POLICY extractions_select ON extractions FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));

GRANT SELECT, INSERT (tenant_id, fingerprint, mapping, engine_version) ON templates TO durchschlag_app;
GRANT UPDATE (mapping, engine_version) ON templates TO durchschlag_app;
GRANT SELECT ON extractions TO durchschlag_app;

-- Worker role: bound to the held lease (ADR-0012). It reads the templates of the job's tenant, and reads and appends
-- the extractions of exactly the document named in the job it holds.
CREATE POLICY templates_worker_select ON templates FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id));
CREATE POLICY extractions_worker_select ON extractions FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND document_id = app.current_job_document_id());
CREATE POLICY extractions_worker_insert ON extractions FOR INSERT TO durchschlag_worker
  WITH CHECK (app.job_lease_held(tenant_id) AND document_id = app.current_job_document_id());

GRANT SELECT ON templates TO durchschlag_worker;
GRANT SELECT ON extractions TO durchschlag_worker;
GRANT INSERT (tenant_id, document_id, tier, result, provenance, text_model, engine_version, template_id,
              duration_ms, timings) ON extractions TO durchschlag_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. app.enqueue_extract(): called by the convert job, in its own transaction, while it holds its lease.
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.enqueue_extract() RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
  DECLARE
    v_tenant   uuid;
    v_trace    text;
    v_document uuid;
    v_id       uuid;
  BEGIN
    SELECT j.tenant_id, j.trace_id INTO v_tenant, v_trace
      FROM public.jobs j
     WHERE j.id = app.current_job_id() AND j.type = 'convert';
    IF v_tenant IS NULL OR NOT app.job_lease_held(v_tenant) THEN
      RAISE EXCEPTION 'enqueue_extract needs a held convert lease' USING ERRCODE = '42501';
    END IF;
    v_document := app.current_job_document_id();
    IF v_document IS NULL THEN
      RAISE EXCEPTION 'the convert job names no document' USING ERRCODE = '22023';
    END IF;
    -- Same trace id: the extract job continues the upload's trace.
    INSERT INTO public.jobs (tenant_id, type, dedupe_key, payload, trace_id)
    VALUES (v_tenant, 'extract', 'extract:' || v_document::text,
            pg_catalog.jsonb_build_object('documentId', v_document), v_trace)
    ON CONFLICT (tenant_id, type, dedupe_key) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT j.id INTO v_id FROM public.jobs j
       WHERE j.tenant_id = v_tenant AND j.type = 'extract' AND j.dedupe_key = 'extract:' || v_document::text;
    END IF;
    RETURN v_id;
  END
  $$;

REVOKE ALL ON FUNCTION app.enqueue_extract() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_extract() TO durchschlag_worker;
