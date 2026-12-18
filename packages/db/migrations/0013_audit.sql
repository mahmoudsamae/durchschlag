-- 0013: the audit log (ADR-0017). Runs as durchschlag_migrator.
-- One append-only, hash-chained log per tenant. Events come from triggers wherever the fact lives in a table, so no
-- code path can forget them; only "download" is written by a function the web app calls. The payload holds ids,
-- codes and masked values, never personal data.
--
-- hash = sha256( canonical text of the event, which ends with prev_hash ). Canonical form, version 1, one value per
-- line: 'durchschlag-audit-v1', tenant, seq, at_ms, actor_kind, actor_id, action, target_type, target_id,
-- payload, prev_hash. Empty string for a missing id. The payload is {"key":"value",...}: keys sorted bytewise,
-- no whitespace, values in the restricted character set below (no escaping needed). prev_hash of seq 1 is 64 zeros.
-- packages/db/src/audit.ts computes the same text in TypeScript; a test compares both.

CREATE TABLE audit_log (
  -- No foreign key on purpose: the log outlives the tenant row (the privileged deletion path never touches it).
  tenant_id   uuid NOT NULL,
  seq         bigint NOT NULL CHECK (seq >= 1),
  at_ms       bigint NOT NULL CHECK (at_ms > 0),
  actor_kind  text NOT NULL CHECK (actor_kind IN ('user', 'worker', 'system')),
  actor_id    uuid,
  action      text NOT NULL CHECK (action ~ '^[a-z]+(\.[a-z_]+)+$' AND length(action) <= 60),
  target_type text NOT NULL CHECK (target_type IN ('invoice', 'artifact', 'user', 'tenant', 'range')),
  target_id   uuid,
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  prev_hash   text NOT NULL CHECK (prev_hash ~ '^[0-9a-f]{64}$'),
  hash        text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (tenant_id, seq),
  CONSTRAINT audit_log_actor_with_kind CHECK ((actor_kind = 'user') = (actor_id IS NOT NULL))
);

-- The head of each chain: the last seq and hash. The lock on this row serializes appends of one tenant.
CREATE TABLE audit_heads (
  tenant_id uuid PRIMARY KEY,
  seq       bigint NOT NULL CHECK (seq >= 0),
  hash      text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$')
);

CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION app.append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.append_only();

ALTER TABLE audit_log   ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log   FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_heads FORCE ROW LEVEL SECURITY;
-- Every role of the tenant reads the log (an advisor too: it is what a tax audit asks for). Nobody writes it.
CREATE POLICY audit_log_select ON audit_log FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
GRANT SELECT ON audit_log TO durchschlag_app;

-- ---------------------------------------------------------------------------------------------------------------
-- Appending
-- ---------------------------------------------------------------------------------------------------------------

-- Canonical payload text: {"k":"v",...} with keys in bytewise order. Refuses anything outside the allowed shape,
-- so a careless trigger can never put free text or personal data into the log.
CREATE FUNCTION app.audit_payload_text(p_payload jsonb) RETURNS text
  LANGUAGE plpgsql IMMUTABLE SET search_path = ''
  AS $$
DECLARE
  v_text text;
BEGIN
  IF pg_catalog.jsonb_typeof(p_payload) <> 'object' OR (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(p_payload)) > 8 THEN
    RAISE EXCEPTION 'audit payload must be an object with at most 8 keys' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(p_payload) e
              WHERE e.key !~ '^[a-z][a-zA-Z0-9]{0,29}$'
                 OR pg_catalog.jsonb_typeof(e.value) <> 'string'
                 OR (e.value #>> '{}') !~ '^[A-Za-z0-9_.:/*+ -]{0,100}$') THEN
    RAISE EXCEPTION 'audit payload keys and values are restricted to short plain strings' USING ERRCODE = '22023';
  END IF;
  SELECT '{' || COALESCE(pg_catalog.string_agg('"' || e.key || '":"' || (e.value #>> '{}') || '"', ',' ORDER BY e.key COLLATE "C"), '') || '}'
    INTO v_text FROM pg_catalog.jsonb_each(p_payload) e;
  RETURN v_text;
END $$;

-- Appends one event to the chain of a tenant. The actor comes from the transaction context, never from a caller.
CREATE FUNCTION app.audit_append(p_tenant uuid, p_action text, p_target_type text, p_target uuid, p_payload jsonb)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_seq       bigint;
  v_prev      text;
  v_kind      text := CASE WHEN app.current_worker_id() IS NOT NULL THEN 'worker'
                           WHEN app.current_user_id() IS NOT NULL THEN 'user' ELSE 'system' END;
  v_actor     uuid := CASE WHEN app.current_worker_id() IS NULL THEN app.current_user_id() END;
  v_at        bigint := pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.clock_timestamp()) * 1000)::bigint;
  v_canonical text;
BEGIN
  INSERT INTO public.audit_heads (tenant_id, seq, hash)
  VALUES (p_tenant, 0, pg_catalog.repeat('0', 64))
  ON CONFLICT (tenant_id) DO NOTHING;
  SELECT h.seq + 1, h.hash INTO v_seq, v_prev FROM public.audit_heads h WHERE h.tenant_id = p_tenant FOR UPDATE;

  v_canonical := pg_catalog.concat_ws(E'\n', 'durchschlag-audit-v1', p_tenant::text, v_seq::text, v_at::text, v_kind,
                   COALESCE(v_actor::text, ''), p_action, p_target_type, COALESCE(p_target::text, ''),
                   app.audit_payload_text(p_payload), v_prev);
  INSERT INTO public.audit_log (tenant_id, seq, at_ms, actor_kind, actor_id, action, target_type, target_id, payload,
                                prev_hash, hash)
  VALUES (p_tenant, v_seq, v_at, v_kind, v_actor, p_action, p_target_type, p_target, p_payload, v_prev,
          pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_canonical, 'UTF8')), 'hex'))
  RETURNING hash INTO v_prev;
  UPDATE public.audit_heads SET seq = v_seq, hash = v_prev WHERE tenant_id = p_tenant;
END $$;

-- The head of the current tenant's chain (what the UI shows and every export carries).
CREATE FUNCTION app.audit_head() RETURNS TABLE (seq bigint, hash text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT h.seq, h.hash FROM public.audit_heads h
     WHERE h.tenant_id = app.current_tenant_id() AND app.can_read(h.tenant_id)
  $$;

-- A download of a final file. The web app calls this when it hands out a signed URL's file; the tenant and the
-- actor come from the context, and the artifact must belong to the tenant.
CREATE FUNCTION app.audit_download(p_artifact uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_kind   text;
  v_invoice uuid;
BEGIN
  IF v_tenant IS NULL OR NOT app.can_read(v_tenant) THEN
    RETURN false;
  END IF;
  SELECT a.kind, a.invoice_id INTO v_kind, v_invoice
    FROM public.invoice_artifacts a WHERE a.tenant_id = v_tenant AND a.id = p_artifact;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM app.audit_append(v_tenant, 'artifact.downloaded', 'artifact', p_artifact,
                           pg_catalog.jsonb_build_object('kind', v_kind, 'invoice', v_invoice::text));
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Triggers: invoices
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.audit_invoices() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.corrects_invoice_id IS NOT NULL THEN
      PERFORM app.audit_append(NEW.tenant_id, 'invoice.correction_created', 'invoice', NEW.id,
                               pg_catalog.jsonb_build_object('original', NEW.corrects_invoice_id::text));
    ELSIF NEW.reissue_of_invoice_id IS NOT NULL THEN
      PERFORM app.audit_append(NEW.tenant_id, 'invoice.reissue_created', 'invoice', NEW.id,
                               pg_catalog.jsonb_build_object('original', NEW.reissue_of_invoice_id::text));
    END IF;
    RETURN NULL;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'in_review' AND NEW.status = 'reviewed' THEN
      PERFORM app.audit_append(NEW.tenant_id, 'review.confirmed', 'invoice', NEW.id,
                               pg_catalog.jsonb_build_object('round', NEW.review_round::text));
    ELSIF OLD.status = 'reviewed' AND NEW.status = 'validated' THEN
      PERFORM app.audit_append(NEW.tenant_id, 'validation.passed', 'invoice', NEW.id,
                               pg_catalog.jsonb_build_object('round', NEW.review_round::text));
    ELSIF OLD.status = 'reviewed' AND NEW.status = 'validation_failed' THEN
      PERFORM app.audit_append(NEW.tenant_id, 'validation.rejected', 'invoice', NEW.id,
                               pg_catalog.jsonb_build_object('round', NEW.review_round::text));
    ELSIF OLD.status = 'reviewed' AND NEW.status = 'failed' THEN
      PERFORM app.audit_append(NEW.tenant_id, 'validation.errored', 'invoice', NEW.id,
                               pg_catalog.jsonb_build_object('round', NEW.review_round::text));
    ELSIF OLD.status = 'validation_failed' AND NEW.status = 'in_review' THEN
      PERFORM app.audit_append(NEW.tenant_id, 'review.reopened', 'invoice', NEW.id, '{}'::jsonb);
    ELSIF OLD.status = 'failed' AND NEW.status = 'reviewed' THEN
      PERFORM app.audit_append(NEW.tenant_id, 'validation.retried', 'invoice', NEW.id, '{}'::jsonb);
    ELSIF OLD.status = 'finalized' AND NEW.status = 'sent' THEN
      PERFORM app.audit_append(NEW.tenant_id, 'invoice.sent', 'invoice', NEW.id,
                               pg_catalog.jsonb_build_object('number', NEW.invoice_number));
    ELSIF NEW.status = 'cancelled' THEN
      PERFORM app.audit_append(NEW.tenant_id, 'invoice.cancelled', 'invoice', NEW.id,
                               pg_catalog.jsonb_build_object('number', NEW.invoice_number,
                                                             'by', NEW.cancelled_by_invoice_id::text));
    END IF;
  END IF;

  -- The number is written right after the status in app.finalize_invoice: that is the moment of finalization.
  IF OLD.invoice_number IS NULL AND NEW.invoice_number IS NOT NULL THEN
    PERFORM app.audit_append(NEW.tenant_id, 'invoice.finalized', 'invoice', NEW.id,
                             pg_catalog.jsonb_build_object('number', NEW.invoice_number, 'type', NEW.document_type));
  END IF;

  IF NEW.artifacts_status IS DISTINCT FROM OLD.artifacts_status AND OLD.artifacts_status IS NOT NULL THEN
    PERFORM app.audit_append(NEW.tenant_id,
      CASE NEW.artifacts_status WHEN 'ready' THEN 'artifacts.ready' WHEN 'failed' THEN 'artifacts.failed'
                                ELSE 'artifacts.retried' END,
      'invoice', NEW.id, pg_catalog.jsonb_build_object('number', NEW.invoice_number));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER invoices_audit AFTER INSERT OR UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION app.audit_invoices();

-- ---------------------------------------------------------------------------------------------------------------
-- Triggers: number ranges, master data, members
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.audit_ranges() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF TG_TABLE_NAME = 'number_range_prefixes' THEN
    PERFORM app.audit_append(NEW.tenant_id, 'range.prefix_changed', 'range', NULL,
      pg_catalog.jsonb_build_object('kind', NEW.kind, 'fromYear', NEW.valid_from_year::text, 'prefix', NEW.prefix));
  ELSE
    PERFORM app.audit_append(NEW.tenant_id, 'range.start_changed', 'range', NULL,
      pg_catalog.jsonb_build_object('kind', NEW.kind, 'year', NEW.year::text, 'first', NEW.first_number::text));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER number_range_prefixes_audit AFTER INSERT OR UPDATE ON number_range_prefixes
  FOR EACH ROW EXECUTE FUNCTION app.audit_ranges();
CREATE TRIGGER number_range_starts_audit AFTER INSERT OR UPDATE ON number_range_starts
  FOR EACH ROW EXECUTE FUNCTION app.audit_ranges();

-- Master data: which parts changed, and IBAN and BIC masked except the last 4 characters (as master_data_audit).
CREATE FUNCTION app.audit_master_data() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_payload jsonb := '{}'::jsonb;
  v_old     jsonb := CASE WHEN TG_OP = 'UPDATE' THEN OLD.master END;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM app.audit_append(NEW.tenant_id, 'masterdata.created', 'tenant', NEW.tenant_id, '{}'::jsonb);
    RETURN NULL;
  END IF;
  IF v_old -> 'seller' IS DISTINCT FROM NEW.master -> 'seller' THEN
    v_payload := v_payload || '{"seller":"changed"}'::jsonb;
  END IF;
  IF v_old -> 'contact' IS DISTINCT FROM NEW.master -> 'contact' THEN
    v_payload := v_payload || '{"contact":"changed"}'::jsonb;
  END IF;
  IF v_old #> '{payment}' IS DISTINCT FROM NEW.master #> '{payment}' THEN
    v_payload := v_payload || '{"payment":"changed"}'::jsonb;
  END IF;
  IF v_old #>> '{payment,iban}' IS DISTINCT FROM NEW.master #>> '{payment,iban}' THEN
    v_payload := v_payload || pg_catalog.jsonb_build_object(
      'ibanOld', COALESCE(app.mask_tail(v_old #>> '{payment,iban}'), ''),
      'ibanNew', COALESCE(app.mask_tail(NEW.master #>> '{payment,iban}'), ''));
  END IF;
  IF v_old #>> '{payment,bic}' IS DISTINCT FROM NEW.master #>> '{payment,bic}' THEN
    v_payload := v_payload || pg_catalog.jsonb_build_object(
      'bicOld', COALESCE(app.mask_tail(v_old #>> '{payment,bic}'), ''),
      'bicNew', COALESCE(app.mask_tail(NEW.master #>> '{payment,bic}'), ''));
  END IF;
  IF v_payload <> '{}'::jsonb THEN
    PERFORM app.audit_append(NEW.tenant_id, 'masterdata.changed', 'tenant', NEW.tenant_id, v_payload);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tenant_master_data_audit_chain AFTER INSERT OR UPDATE ON tenant_master_data
  FOR EACH ROW EXECUTE FUNCTION app.audit_master_data();

CREATE FUNCTION app.audit_memberships() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM app.audit_append(NEW.tenant_id, 'member.added', 'user', NEW.user_id, pg_catalog.jsonb_build_object('role', NEW.role));
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.role IS DISTINCT FROM NEW.role OR OLD.advisor_expires_at IS DISTINCT FROM NEW.advisor_expires_at THEN
      PERFORM app.audit_append(NEW.tenant_id, 'member.role_changed', 'user', NEW.user_id,
                               pg_catalog.jsonb_build_object('from', OLD.role, 'to', NEW.role));
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = OLD.tenant_id) THEN
    -- Not while the whole company is being deleted (the privileged deletion path).
    PERFORM app.audit_append(OLD.tenant_id, 'member.removed', 'user', OLD.user_id, pg_catalog.jsonb_build_object('role', OLD.role));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER memberships_audit AFTER INSERT OR UPDATE OR DELETE ON memberships
  FOR EACH ROW EXECUTE FUNCTION app.audit_memberships();

REVOKE ALL ON FUNCTION app.audit_payload_text(jsonb), app.audit_append(uuid, text, text, uuid, jsonb), app.audit_head(),
                       app.audit_download(uuid), app.audit_invoices(), app.audit_ranges(), app.audit_master_data(),
                       app.audit_memberships()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.audit_head(), app.audit_download(uuid) TO durchschlag_app;
