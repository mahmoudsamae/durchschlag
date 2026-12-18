-- 0009: team guards, tenant master data and the audit of payment details. See ADR-0016.
-- Runs as durchschlag_migrator.

-- ---------------------------------------------------------------------------------------------------------------
-- Team rules the database itself enforces, whatever code calls it
-- ---------------------------------------------------------------------------------------------------------------

-- The last owner of a tenant cannot be removed or demoted. The owner rows are locked first, so two owners who
-- demote each other at the same moment cannot both succeed. A deleted tenant takes its memberships with it (the
-- cascade runs after the tenant row is gone), which stays allowed.
CREATE FUNCTION app.memberships_keep_owner() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF OLD.role = 'owner' AND (TG_OP = 'DELETE' OR NEW.role <> 'owner')
     AND EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = OLD.tenant_id) THEN
    PERFORM 1 FROM public.memberships m WHERE m.tenant_id = OLD.tenant_id AND m.role = 'owner' FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM public.memberships m
                    WHERE m.tenant_id = OLD.tenant_id AND m.role = 'owner' AND m.user_id <> OLD.user_id) THEN
      RAISE EXCEPTION 'the last owner cannot leave or be demoted' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

CREATE TRIGGER memberships_keep_owner BEFORE UPDATE OR DELETE ON memberships
  FOR EACH ROW EXECUTE FUNCTION app.memberships_keep_owner();

-- A removed member, a changed role or a changed advisor period ends that user's sessions for that tenant. Their
-- cookies stop working at once; they sign in again and get a new session id. (Another person's cookie cannot be
-- rotated from here, so ending it is the way to "new session id on role change".)
CREATE FUNCTION app.memberships_end_sessions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  DELETE FROM public.sessions s WHERE s.user_id = OLD.user_id AND s.tenant_id = OLD.tenant_id;
  RETURN NULL;
END $$;

CREATE TRIGGER memberships_end_sessions_delete AFTER DELETE ON memberships
  FOR EACH ROW EXECUTE FUNCTION app.memberships_end_sessions();
CREATE TRIGGER memberships_end_sessions_update AFTER UPDATE ON memberships
  FOR EACH ROW WHEN (OLD.role IS DISTINCT FROM NEW.role OR OLD.advisor_expires_at IS DISTINCT FROM NEW.advisor_expires_at)
  EXECUTE FUNCTION app.memberships_end_sessions();

-- ---------------------------------------------------------------------------------------------------------------
-- Tenant master data: the only source of seller identity and payment details (ADR-0001)
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE tenant_master_data (
  tenant_id  uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  -- TenantMasterDataSchema of packages/core; validated in code on every read and write, here only shape-checked.
  master     jsonb NOT NULL CHECK (jsonb_typeof(master) = 'object'),
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE tenant_master_data ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_master_data FORCE ROW LEVEL SECURITY;

-- Every role of the tenant reads; only owners write; nobody deletes (the row goes with its tenant).
CREATE POLICY tenant_master_data_select ON tenant_master_data FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY tenant_master_data_insert ON tenant_master_data FOR INSERT TO durchschlag_app
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.is_owner(tenant_id));
CREATE POLICY tenant_master_data_update ON tenant_master_data FOR UPDATE TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.is_owner(tenant_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.is_owner(tenant_id));

GRANT SELECT ON tenant_master_data TO durchschlag_app;
GRANT INSERT (tenant_id, master) ON tenant_master_data TO durchschlag_app;
GRANT UPDATE (master) ON tenant_master_data TO durchschlag_app;

-- updated_by is set by the database from the transaction context, never by a parameter.
CREATE FUNCTION app.master_data_stamp() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  NEW.updated_by := app.current_user_id();
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_master_data_stamp BEFORE INSERT OR UPDATE ON tenant_master_data
  FOR EACH ROW EXECUTE FUNCTION app.master_data_stamp();

-- ---------------------------------------------------------------------------------------------------------------
-- Audit of IBAN and BIC changes (security T4/T6: payment details are what a fraudster changes)
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE master_data_audit (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id         bigint GENERATED ALWAYS AS IDENTITY,
  field      text NOT NULL CHECK (field IN ('iban', 'bic')),
  user_id    uuid,
  -- Masked except the last 4 characters: the log itself must not become a source of payment details.
  old_masked text,
  new_masked text,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

ALTER TABLE master_data_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_data_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY master_data_audit_select ON master_data_audit FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.is_owner(tenant_id));
-- Read only. Rows come from the trigger below, which runs as the owner of the table.
GRANT SELECT ON master_data_audit TO durchschlag_app;

CREATE FUNCTION app.mask_tail(p_value text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = ''
  AS $$ SELECT CASE WHEN p_value IS NULL THEN NULL
                    WHEN pg_catalog.length(p_value) <= 4 THEN p_value
                    ELSE pg_catalog.repeat('*', pg_catalog.length(p_value) - 4) || pg_catalog.right(p_value, 4)
               END $$;

CREATE FUNCTION app.master_data_audit_payment() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_old_iban text := CASE WHEN TG_OP = 'UPDATE' THEN OLD.master #>> '{payment,iban}' END;
  v_old_bic  text := CASE WHEN TG_OP = 'UPDATE' THEN OLD.master #>> '{payment,bic}' END;
BEGIN
  IF v_old_iban IS DISTINCT FROM NEW.master #>> '{payment,iban}' THEN
    INSERT INTO public.master_data_audit (tenant_id, field, user_id, old_masked, new_masked)
    VALUES (NEW.tenant_id, 'iban', app.current_user_id(), app.mask_tail(v_old_iban), app.mask_tail(NEW.master #>> '{payment,iban}'));
  END IF;
  IF v_old_bic IS DISTINCT FROM NEW.master #>> '{payment,bic}' THEN
    INSERT INTO public.master_data_audit (tenant_id, field, user_id, old_masked, new_masked)
    VALUES (NEW.tenant_id, 'bic', app.current_user_id(), app.mask_tail(v_old_bic), app.mask_tail(NEW.master #>> '{payment,bic}'));
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER tenant_master_data_audit AFTER INSERT OR UPDATE ON tenant_master_data
  FOR EACH ROW EXECUTE FUNCTION app.master_data_audit_payment();

REVOKE ALL ON FUNCTION app.memberships_keep_owner(), app.memberships_end_sessions(), app.master_data_stamp(),
                       app.mask_tail(text), app.master_data_audit_payment() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.master_data_stamp(), app.mask_tail(text) TO durchschlag_app;
