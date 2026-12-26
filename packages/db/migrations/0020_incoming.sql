-- 0020: incoming e-invoices (ADR-0021). Runs as durchschlag_migrator.
--   * what became of each received file (incoming_files), the recorded invoice (incoming_invoices) and the answers
--     of the validator (incoming_validations, append-only);
--   * what was received is immutable and nothing here is ever deleted; only the status of the invoice moves;
--   * the job types `receive` and `incoming_validate`, with worker access bound to the lease;
--   * audit events, the export of incoming invoices and the storage references.
-- No numbering, no finalize, no Storno: an incoming invoice is somebody else's document.

ALTER TABLE jobs DROP CONSTRAINT jobs_type_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_type_check
  CHECK (type IN ('noop', 'convert', 'extract', 'validate', 'render_artifacts', 'export', 'billing_sync',
                  'receive', 'incoming_validate'));

-- ---------------------------------------------------------------------------------------------------------------
-- The recorded invoice
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE incoming_invoices (
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  -- The received file, byte for byte (documents is immutable).
  document_id       uuid NOT NULL,
  received_at       timestamptz NOT NULL DEFAULT now(),
  syntax            text NOT NULL CHECK (syntax IN ('cii', 'ubl')),
  profile           text CHECK (length(profile) <= 2000),
  -- The XML: the file itself, or the attachment of the PDF.
  xml_sha256        text NOT NULL CHECK (xml_sha256 ~ '^[0-9a-f]{64}$'),
  xml_size_bytes    bigint NOT NULL CHECK (xml_size_bytes > 0),
  xml_storage_key   text NOT NULL CHECK (xml_storage_key = tenant_id::text || '/incoming/' || xml_sha256 || '.xml'),
  -- IncomingInvoiceSchema of packages/core, validated in code.
  content           jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  -- IncomingWarningSchema[], decided once at receipt.
  warnings          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(warnings) = 'array'),
  -- The folded name. The bank history is found by the VAT identifier, or else by this.
  seller_name_key   text NOT NULL DEFAULT '' CHECK (length(seller_name_key) <= 2000),
  seller_vat_id     text CHECK (length(seller_vat_id) BETWEEN 1 AND 40),
  seller_name       text NOT NULL DEFAULT '' CHECK (length(seller_name) <= 2000),
  invoice_number    text NOT NULL DEFAULT '' CHECK (length(invoice_number) <= 2000),
  issue_date        date,
  due_date          date,
  skonto_date       date,
  currency          text CHECK (length(currency) <= 10),
  payable_cents     bigint,
  -- Every account named for payment, canonical, sorted and separated by spaces.
  ibans             text CHECK (length(ibans) <= 400),
  bank_warning      boolean NOT NULL DEFAULT false,
  -- Invoice date, or else the day it arrived (German time). Set by trigger.
  sort_date         date NOT NULL DEFAULT CURRENT_DATE,
  status            text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'checked', 'paid')),
  checked_at        timestamptz,
  checked_by        uuid,
  paid_at           timestamptz,
  paid_by           uuid,
  -- A person said they confirmed the bank details by phone. Never set by the machine, never taken back.
  bank_confirmed    boolean NOT NULL DEFAULT false,
  bank_confirmed_at timestamptz,
  bank_confirmed_by uuid,
  -- The latest row of incoming_validations, copied by trigger for the list.
  verdict           text NOT NULL DEFAULT 'pending'
                    CHECK (verdict IN ('pending', 'valid', 'invalid', 'not_checkable', 'unavailable')),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, document_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id)
);

-- The second safety net behind the duplicate check of the receive job. Without a VAT identifier the pair is too weak
-- to refuse a record, so it only warns.
CREATE UNIQUE INDEX incoming_seller_number_idx
  ON incoming_invoices (tenant_id, seller_vat_id, invoice_number)
  WHERE seller_vat_id IS NOT NULL AND invoice_number <> '';
CREATE INDEX incoming_list_idx ON incoming_invoices (tenant_id, sort_date DESC, id DESC);
CREATE INDEX incoming_seller_vat_idx ON incoming_invoices (tenant_id, seller_vat_id, received_at DESC);
CREATE INDEX incoming_seller_key_idx ON incoming_invoices (tenant_id, seller_name_key, received_at DESC);
CREATE INDEX incoming_seller_name_trgm_idx ON incoming_invoices USING gin (seller_name gin_trgm_ops);
CREATE INDEX incoming_number_trgm_idx ON incoming_invoices USING gin (invoice_number gin_trgm_ops);

CREATE FUNCTION app.incoming_invoices_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
DECLARE
  -- Everything else is what was received, and never changes.
  v_mutable constant text[] := ARRAY['status', 'checked_at', 'checked_by', 'paid_at', 'paid_by', 'bank_confirmed',
                                     'bank_confirmed_at', 'bank_confirmed_by', 'verdict'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a received invoice is never deleted' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.sort_date := COALESCE(NEW.issue_date, (NEW.received_at AT TIME ZONE 'Europe/Berlin')::date);
    NEW.status := 'received';
    NEW.verdict := 'pending';
    NEW.checked_at := NULL;
    NEW.checked_by := NULL;
    NEW.paid_at := NULL;
    NEW.paid_by := NULL;
    NEW.bank_confirmed := false;
    NEW.bank_confirmed_at := NULL;
    NEW.bank_confirmed_by := NULL;
    RETURN NEW;
  END IF;

  IF (pg_catalog.to_jsonb(NEW) - v_mutable) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - v_mutable) THEN
    RAISE EXCEPTION 'a received invoice is immutable' USING ERRCODE = '55000';
  END IF;

  -- The stamps are the database's own: whatever a statement sets is replaced.
  NEW.checked_at := OLD.checked_at;
  NEW.checked_by := OLD.checked_by;
  NEW.paid_at := OLD.paid_at;
  NEW.paid_by := OLD.paid_by;
  NEW.bank_confirmed_at := OLD.bank_confirmed_at;
  NEW.bank_confirmed_by := OLD.bank_confirmed_by;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'received' AND NEW.status = 'checked' THEN
      NEW.checked_at := pg_catalog.now();
      NEW.checked_by := app.current_user_id();
    ELSIF OLD.status = 'checked' AND NEW.status = 'paid' THEN
      NEW.paid_at := pg_catalog.now();
      NEW.paid_by := app.current_user_id();
    ELSIF OLD.status = 'paid' AND NEW.status = 'checked' THEN
      NEW.paid_at := NULL;
      NEW.paid_by := NULL;
    ELSE
      RAISE EXCEPTION 'an incoming invoice cannot go from % to %', OLD.status, NEW.status USING ERRCODE = '55000';
    END IF;
  END IF;

  IF NEW.bank_confirmed IS DISTINCT FROM OLD.bank_confirmed THEN
    IF NOT NEW.bank_confirmed THEN
      RAISE EXCEPTION 'a bank confirmation is not taken back' USING ERRCODE = '55000';
    END IF;
    NEW.bank_confirmed_at := pg_catalog.now();
    NEW.bank_confirmed_by := app.current_user_id();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER incoming_invoices_guard BEFORE INSERT OR UPDATE OR DELETE ON incoming_invoices
  FOR EACH ROW EXECUTE FUNCTION app.incoming_invoices_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- What became of each received file. The upload screen polls it.
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE incoming_files (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  document_id uuid NOT NULL,
  outcome     text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'recorded', 'duplicate', 'refused')),
  code        text CHECK (code ~ '^[a-z][a-z0-9_]{0,39}$'),
  -- The recorded invoice (`recorded`) or the one this file repeats (`duplicate`).
  incoming_id uuid,
  -- For a duplicate with other content: what differs (IncomingDifference of packages/core), and its IBAN.
  differences text[] NOT NULL DEFAULT '{}',
  other_iban  text CHECK (length(other_iban) <= 400),
  created_by  uuid DEFAULT app.current_user_id(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, document_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id),
  FOREIGN KEY (tenant_id, incoming_id) REFERENCES incoming_invoices (tenant_id, id),
  CONSTRAINT incoming_files_invoice_with_outcome CHECK ((incoming_id IS NOT NULL) = (outcome IN ('recorded', 'duplicate'))),
  CONSTRAINT incoming_files_code_with_refusal CHECK ((code IS NOT NULL) = (outcome = 'refused'))
);
CREATE INDEX incoming_files_invoice_idx ON incoming_files (tenant_id, incoming_id);
CREATE TRIGGER incoming_files_touch BEFORE UPDATE ON incoming_files
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- ---------------------------------------------------------------------------------------------------------------
-- The validator's answers
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE incoming_validations (
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id                 bigint GENERATED ALWAYS AS IDENTITY,
  incoming_id        uuid NOT NULL,
  verdict            text NOT NULL CHECK (verdict IN ('valid', 'invalid', 'not_checkable', 'unavailable')),
  scenario           text CHECK (length(scenario) <= 200),
  findings           jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(findings) = 'array'),
  report_sha256      text CHECK (report_sha256 ~ '^[0-9a-f]{64}$'),
  report_storage_key text CHECK (report_storage_key = tenant_id::text || '/incoming/' || report_sha256 || '.xml'),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, incoming_id) REFERENCES incoming_invoices (tenant_id, id),
  CONSTRAINT incoming_validations_report CHECK ((report_sha256 IS NULL) = (report_storage_key IS NULL))
);
CREATE INDEX incoming_validations_invoice_idx ON incoming_validations (tenant_id, incoming_id, id DESC);
CREATE TRIGGER incoming_validations_append_only BEFORE UPDATE OR DELETE ON incoming_validations
  FOR EACH ROW EXECUTE FUNCTION app.append_only();

-- ---------------------------------------------------------------------------------------------------------------
-- The audit chain
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE audit_log DROP CONSTRAINT audit_log_target_type_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_target_type_check
  CHECK (target_type IN ('invoice', 'artifact', 'user', 'tenant', 'range', 'export', 'customer', 'incoming'));
CREATE INDEX audit_log_incoming_idx ON audit_log (tenant_id, target_id) WHERE target_type = 'incoming';

CREATE FUNCTION app.audit_incoming_invoices() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM app.audit_append(NEW.tenant_id, 'incoming.received', 'incoming', NEW.id,
      pg_catalog.jsonb_build_object('syntax', NEW.syntax, 'bankWarning', NEW.bank_warning::text));
    RETURN NULL;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM app.audit_append(NEW.tenant_id,
      CASE WHEN NEW.status = 'paid' THEN 'incoming.paid'
           WHEN OLD.status = 'paid' THEN 'incoming.payment_reverted'
           ELSE 'incoming.checked' END,
      'incoming', NEW.id, '{}'::jsonb);
  END IF;
  IF NEW.bank_confirmed AND NOT OLD.bank_confirmed THEN
    PERFORM app.audit_append(NEW.tenant_id, 'incoming.bank_confirmed', 'incoming', NEW.id, '{}'::jsonb);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER incoming_invoices_audit AFTER INSERT OR UPDATE ON incoming_invoices
  FOR EACH ROW EXECUTE FUNCTION app.audit_incoming_invoices();

CREATE FUNCTION app.audit_incoming_files() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF NEW.outcome = 'duplicate' AND OLD.outcome <> 'duplicate' THEN
    PERFORM app.audit_append(NEW.tenant_id, 'incoming.duplicate', 'incoming', NEW.incoming_id,
      pg_catalog.jsonb_build_object('differs', pg_catalog.array_to_string(NEW.differences, ' ')));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER incoming_files_audit AFTER UPDATE ON incoming_files
  FOR EACH ROW EXECUTE FUNCTION app.audit_incoming_files();

CREATE FUNCTION app.incoming_validated() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  UPDATE public.incoming_invoices SET verdict = NEW.verdict
   WHERE tenant_id = NEW.tenant_id AND id = NEW.incoming_id;
  PERFORM app.audit_append(NEW.tenant_id, 'incoming.validated', 'incoming', NEW.incoming_id,
    pg_catalog.jsonb_build_object('verdict', NEW.verdict));
  RETURN NULL;
END $$;
CREATE TRIGGER incoming_validations_stamp AFTER INSERT ON incoming_validations
  FOR EACH ROW EXECUTE FUNCTION app.incoming_validated();

-- Somebody opened the invoice. Once per person and invoice: a page reload is not an event.
CREATE FUNCTION app.audit_incoming_viewed(p_incoming uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_user   uuid := app.current_user_id();
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR NOT app.can_read(v_tenant) THEN
    RETURN false;
  END IF;
  -- The row lock makes two parallel calls of the same person write one event.
  PERFORM 1 FROM public.incoming_invoices WHERE tenant_id = v_tenant AND id = p_incoming FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.audit_log l
                  WHERE l.tenant_id = v_tenant AND l.target_type = 'incoming' AND l.target_id = p_incoming
                    AND l.action = 'incoming.viewed' AND l.actor_id = v_user) THEN
    PERFORM app.audit_append(v_tenant, 'incoming.viewed', 'incoming', p_incoming, '{}'::jsonb);
  END IF;
  RETURN true;
END $$;

CREATE FUNCTION app.audit_incoming_download(p_incoming uuid, p_kind text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR NOT app.can_read(v_tenant) OR p_kind NOT IN ('original', 'xml', 'report') THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM public.incoming_invoices WHERE tenant_id = v_tenant AND id = p_incoming;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM app.audit_append(v_tenant, 'incoming.downloaded', 'incoming', p_incoming,
                           pg_catalog.jsonb_build_object('kind', p_kind));
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Jobs
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.current_job_incoming_id() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT CASE WHEN j.payload ->> 'incomingId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (j.payload ->> 'incomingId')::uuid END
      FROM public.jobs j
     WHERE j.id = app.current_job_id()
  $$;

-- The web app, after it stored a received file. Idempotent: the same file again changes nothing, except that a file
-- whose processing died gets another attempt.
CREATE FUNCTION app.register_incoming(p_document uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_fresh  boolean;
  v_round  integer;
BEGIN
  IF v_tenant IS NULL OR NOT app.can_write(v_tenant) THEN
    RAISE EXCEPTION 'not allowed to receive invoices for this tenant' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.documents WHERE tenant_id = v_tenant AND id = p_document;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown document' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.incoming_files (tenant_id, document_id) VALUES (v_tenant, p_document)
  ON CONFLICT (tenant_id, document_id) DO NOTHING;
  v_fresh := FOUND;
  IF NOT v_fresh THEN
    UPDATE public.incoming_files SET outcome = 'pending', code = NULL
     WHERE tenant_id = v_tenant AND document_id = p_document
       AND (outcome = 'refused' AND code = 'processing_failed'
            OR outcome = 'pending' AND NOT EXISTS (
                 SELECT 1 FROM public.jobs j
                  WHERE j.tenant_id = v_tenant AND j.type = 'receive' AND j.payload ->> 'documentId' = p_document::text
                    AND j.status IN ('queued', 'running', 'failed')));
    IF NOT FOUND THEN
      RETURN false;
    END IF;
  END IF;

  SELECT pg_catalog.count(*)::integer INTO v_round FROM public.jobs j
   WHERE j.tenant_id = v_tenant AND j.type = 'receive' AND j.payload ->> 'documentId' = p_document::text;
  INSERT INTO public.jobs (tenant_id, type, dedupe_key, payload)
  VALUES (v_tenant, 'receive', 'receive:' || p_document::text || ':' || v_round::text,
          pg_catalog.jsonb_build_object('documentId', p_document))
  ON CONFLICT (tenant_id, type, dedupe_key) DO NOTHING;
  RETURN v_fresh;
END $$;

-- Queues one validation unless one is waiting or running already. Internal: the callers check who is asking.
CREATE FUNCTION app.queue_incoming_validate(p_tenant uuid, p_incoming uuid, p_trace text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_round integer;
BEGIN
  IF EXISTS (SELECT 1 FROM public.jobs j
              WHERE j.tenant_id = p_tenant AND j.type = 'incoming_validate'
                AND j.payload ->> 'incomingId' = p_incoming::text AND j.status IN ('queued', 'running', 'failed')) THEN
    RETURN;
  END IF;
  SELECT pg_catalog.count(*)::integer INTO v_round FROM public.jobs j
   WHERE j.tenant_id = p_tenant AND j.type = 'incoming_validate' AND j.payload ->> 'incomingId' = p_incoming::text;
  INSERT INTO public.jobs (tenant_id, type, dedupe_key, payload, trace_id)
  VALUES (p_tenant, 'incoming_validate', 'incoming_validate:' || p_incoming::text || ':' || v_round::text,
          pg_catalog.jsonb_build_object('incomingId', p_incoming),
          COALESCE(p_trace, pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '')))
  ON CONFLICT (tenant_id, type, dedupe_key) DO NOTHING;
END $$;

-- The receive job, in the transaction that recorded the invoice.
CREATE FUNCTION app.enqueue_incoming_validate(p_incoming uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant   uuid;
  v_trace    text;
BEGIN
  SELECT j.tenant_id, j.trace_id INTO v_tenant, v_trace
    FROM public.jobs j WHERE j.id = app.current_job_id() AND j.type = 'receive';
  IF v_tenant IS NULL OR NOT app.job_lease_held(v_tenant) THEN
    RAISE EXCEPTION 'enqueue_incoming_validate needs a held receive lease' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.incoming_invoices i
    WHERE i.tenant_id = v_tenant AND i.id = p_incoming AND i.document_id = app.current_job_document_id();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the invoice does not belong to this job' USING ERRCODE = '42501';
  END IF;
  PERFORM app.queue_incoming_validate(v_tenant, p_incoming, v_trace);
END $$;

-- "Check again", by an owner or member.
CREATE FUNCTION app.recheck_incoming(p_incoming uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR NOT app.can_write(v_tenant) THEN
    RAISE EXCEPTION 'not allowed to check invoices of this tenant' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.incoming_invoices WHERE tenant_id = v_tenant AND id = p_incoming FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM app.queue_incoming_validate(v_tenant, p_incoming, NULL);
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Row level security (InitPlan form, ADR-0018) and privileges
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE incoming_invoices    ENABLE ROW LEVEL SECURITY;
ALTER TABLE incoming_invoices    FORCE ROW LEVEL SECURITY;
ALTER TABLE incoming_files       ENABLE ROW LEVEL SECURITY;
ALTER TABLE incoming_files       FORCE ROW LEVEL SECURITY;
ALTER TABLE incoming_validations ENABLE ROW LEVEL SECURITY;
ALTER TABLE incoming_validations FORCE ROW LEVEL SECURITY;

CREATE POLICY incoming_invoices_select ON incoming_invoices FOR SELECT TO durchschlag_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
CREATE POLICY incoming_invoices_update ON incoming_invoices FOR UPDATE TO durchschlag_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));
CREATE POLICY incoming_files_select ON incoming_files FOR SELECT TO durchschlag_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
CREATE POLICY incoming_validations_select ON incoming_validations FOR SELECT TO durchschlag_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));

-- Worker: the receive job sees the invoices of its tenant (duplicates, bank history) but writes only for its own
-- document; the validation job sees and answers exactly the invoice it names.
CREATE POLICY incoming_invoices_worker_select ON incoming_invoices FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id)
         AND (app.current_job_type() IN ('receive', 'export') OR id = app.current_job_incoming_id()));
CREATE POLICY incoming_invoices_worker_insert ON incoming_invoices FOR INSERT TO durchschlag_worker
  WITH CHECK (app.job_lease_held(tenant_id) AND app.current_job_type() = 'receive'
              AND document_id = app.current_job_document_id());

CREATE POLICY incoming_files_worker_select ON incoming_files FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id)
         AND (document_id = app.current_job_document_id() OR app.current_job_type() = 'export'));
CREATE POLICY incoming_files_worker_update ON incoming_files FOR UPDATE TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND document_id = app.current_job_document_id())
  WITH CHECK (app.job_lease_held(tenant_id) AND document_id = app.current_job_document_id());

CREATE POLICY incoming_validations_worker_select ON incoming_validations FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id)
         AND (app.current_job_type() = 'export' OR incoming_id = app.current_job_incoming_id()));
CREATE POLICY incoming_validations_worker_insert ON incoming_validations FOR INSERT TO durchschlag_worker
  WITH CHECK (app.job_lease_held(tenant_id) AND incoming_id = app.current_job_incoming_id());

GRANT SELECT ON incoming_invoices, incoming_files, incoming_validations TO durchschlag_app, durchschlag_worker;
GRANT UPDATE (status, bank_confirmed) ON incoming_invoices TO durchschlag_app;
GRANT INSERT (tenant_id, id, document_id, syntax, profile, xml_sha256, xml_size_bytes, xml_storage_key, content,
              warnings, seller_name_key, seller_vat_id, seller_name, invoice_number, issue_date, due_date, skonto_date,
              currency, payable_cents, ibans, bank_warning)
  ON incoming_invoices TO durchschlag_worker;
GRANT UPDATE (outcome, code, incoming_id, differences, other_iban) ON incoming_files TO durchschlag_worker;
GRANT INSERT (tenant_id, incoming_id, verdict, scenario, findings, report_sha256, report_storage_key)
  ON incoming_validations TO durchschlag_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- Export: incoming invoices go into the GoBD ZIP by date range
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE exports ADD COLUMN incoming_count integer NOT NULL DEFAULT 0 CHECK (incoming_count >= 0);

CREATE TABLE export_incoming (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  export_id   uuid NOT NULL,
  incoming_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, export_id, incoming_id),
  FOREIGN KEY (tenant_id, export_id) REFERENCES exports (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, incoming_id) REFERENCES incoming_invoices (tenant_id, id)
);
ALTER TABLE export_incoming ENABLE ROW LEVEL SECURITY;
ALTER TABLE export_incoming FORCE ROW LEVEL SECURITY;
CREATE POLICY export_incoming_select ON export_incoming FOR SELECT TO durchschlag_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
CREATE POLICY export_incoming_worker_select ON export_incoming FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND export_id = app.current_job_export_id());
GRANT SELECT ON export_incoming TO durchschlag_app, durchschlag_worker;

-- app.request_export of 0018, with incoming invoices: a GoBD export of a date range takes them as well. A selection
-- of outgoing invoices and the accounting CSV stay outgoing only. CREATE OR REPLACE keeps owner and grants.
CREATE OR REPLACE FUNCTION app.request_export(
  p_kind text,
  p_from date,
  p_to date,
  p_ids uuid[]
) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant    uuid := app.current_tenant_id();
  v_id        uuid;
  v_count     integer;
  v_incoming  integer := 0;
  v_bytes     bigint;
  v_in_bytes  bigint := 0;
  v_job       uuid;
  v_selection boolean := p_ids IS NOT NULL AND pg_catalog.cardinality(p_ids) > 0;
BEGIN
  IF v_tenant IS NULL OR NOT app.can_read(v_tenant) THEN
    RAISE EXCEPTION 'not allowed to export invoices of this tenant' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('gobd', 'csv') THEN
    RAISE EXCEPTION 'invalid export kind' USING ERRCODE = '22023';
  END IF;
  IF NOT v_selection AND (p_from IS NULL OR p_to IS NULL) THEN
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
       (v_selection AND i.id = ANY (p_ids))
       OR (NOT v_selection AND i.sort_date >= p_from AND i.sort_date <= p_to)
     );

  SELECT pg_catalog.count(DISTINCT e.invoice_id)::integer,
         COALESCE(pg_catalog.sum(a.size_bytes), 0)
    INTO v_count, v_bytes
    FROM public.export_invoices e
    JOIN public.invoice_artifacts a
      ON a.tenant_id = e.tenant_id AND a.invoice_id = e.invoice_id
   WHERE e.tenant_id = v_tenant AND e.export_id = v_id;

  IF p_kind = 'gobd' AND NOT v_selection THEN
    INSERT INTO public.export_incoming (tenant_id, export_id, incoming_id)
    SELECT v_tenant, v_id, i.id FROM public.incoming_invoices i
     WHERE i.tenant_id = v_tenant AND i.sort_date >= p_from AND i.sort_date <= p_to;

    SELECT pg_catalog.count(*)::integer,
           COALESCE(pg_catalog.sum(d.size_bytes + i.xml_size_bytes), 0)
      INTO v_incoming, v_in_bytes
      FROM public.export_incoming e
      JOIN public.incoming_invoices i ON i.tenant_id = e.tenant_id AND i.id = e.incoming_id
      JOIN public.documents d ON d.tenant_id = i.tenant_id AND d.id = i.document_id
     WHERE e.tenant_id = v_tenant AND e.export_id = v_id;
  END IF;

  IF v_count = 0 AND v_incoming = 0 THEN
    RAISE EXCEPTION 'export_refused:empty' USING ERRCODE = '55000';
  END IF;
  IF v_count + v_incoming > 500 OR v_bytes + v_in_bytes > 209715200 THEN
    RAISE EXCEPTION 'export_refused:too_large' USING ERRCODE = '55000';
  END IF;

  UPDATE public.exports SET invoice_count = v_count, incoming_count = v_incoming
   WHERE tenant_id = v_tenant AND id = v_id;

  INSERT INTO public.jobs (tenant_id, type, dedupe_key, payload, max_attempts)
  VALUES (v_tenant, 'export', 'export:' || v_id::text,
          pg_catalog.jsonb_build_object('exportId', v_id), 3)
  RETURNING id INTO v_job;

  PERFORM app.audit_append(v_tenant, 'export.created', 'export', v_id,
    pg_catalog.jsonb_build_object('kind', p_kind, 'count', v_count::text, 'incoming', v_incoming::text));
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Storage cleanup: received files are referenced
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.storage_key_referenced(p_key text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.documents d WHERE d.storage_key = p_key)
        OR EXISTS (SELECT 1 FROM public.documents d WHERE d.storage_key || '.pdf' = p_key)
        OR EXISTS (SELECT 1 FROM public.invoice_artifacts a WHERE a.storage_key = p_key)
        OR EXISTS (SELECT 1 FROM public.exports e WHERE e.storage_key = p_key)
        OR EXISTS (SELECT 1 FROM public.incoming_invoices i WHERE i.xml_storage_key = p_key)
        OR EXISTS (SELECT 1 FROM public.incoming_validations v WHERE v.report_storage_key = p_key)
  $$;

REVOKE ALL ON FUNCTION app.incoming_invoices_guard(), app.audit_incoming_invoices(), app.audit_incoming_files(),
                       app.incoming_validated(), app.audit_incoming_viewed(uuid),
                       app.audit_incoming_download(uuid, text), app.current_job_incoming_id(),
                       app.register_incoming(uuid), app.queue_incoming_validate(uuid, uuid, text),
                       app.enqueue_incoming_validate(uuid), app.recheck_incoming(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.audit_incoming_viewed(uuid), app.audit_incoming_download(uuid, text),
                          app.register_incoming(uuid), app.recheck_incoming(uuid)
  TO durchschlag_app;
GRANT EXECUTE ON FUNCTION app.current_job_incoming_id() TO durchschlag_app, durchschlag_worker;
GRANT EXECUTE ON FUNCTION app.enqueue_incoming_validate(uuid) TO durchschlag_worker;
