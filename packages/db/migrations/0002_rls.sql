-- 0002: tenant context, row level security and privileges of the runtime role. See ADR-0008.
-- Runs as durchschlag_migrator. Functions created here are owned by the migrator.

CREATE SCHEMA app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;

-- Context of the current transaction, set by withTenant() (packages/db) with set_config(..., true).
-- NULLIF: on a pooled connection the setting is '' (not NULL) once the transaction that set it has ended;
-- casting '' would raise an error instead of returning no rows.
CREATE FUNCTION app.current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = ''
  AS $$ SELECT NULLIF(pg_catalog.current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = ''
  AS $$ SELECT NULLIF(pg_catalog.current_setting('app.user_id', true), '')::uuid $$;

-- Role of the current user in the CURRENT tenant, or NULL: no context, not a member, an expired advisor, or a
-- tenant other than the current one. SECURITY DEFINER, because the policies on memberships call it and a policy
-- that queried memberships itself would recurse; the owner (migrator) has BYPASSRLS. Empty search_path and
-- schema-qualified names, so that no object of the caller can be substituted.
CREATE FUNCTION app.member_role(p_tenant uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = ''
  AS $$
    SELECT m.role
      FROM public.memberships m
     WHERE p_tenant = app.current_tenant_id()
       AND m.tenant_id = p_tenant
       AND m.user_id = app.current_user_id()
       AND (m.role <> 'advisor' OR m.advisor_expires_at > pg_catalog.now())
  $$;

-- Every role may read; owners and members may write; only owners manage memberships and the tenant record.
CREATE FUNCTION app.can_read(p_tenant uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT app.member_role(p_tenant) IS NOT NULL $$;

CREATE FUNCTION app.can_write(p_tenant uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT COALESCE(app.member_role(p_tenant) IN ('owner', 'member'), false) $$;

CREATE FUNCTION app.is_owner(p_tenant uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT COALESCE(app.member_role(p_tenant) = 'owner', false) $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO durchschlag_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO durchschlag_app;

-- Row level security: ENABLED and FORCED (FORCE also binds the owner unless it has BYPASSRLS).
ALTER TABLE tenants     ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants     FORCE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE customers   ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers   FORCE ROW LEVEL SECURITY;
ALTER TABLE invoices    ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices    FORCE ROW LEVEL SECURITY;

-- tenants: no tenant_id; the row is the tenant. No INSERT or DELETE policy and no such privilege: creating and
-- removing tenants is a privileged path (onboarding, session 7).
CREATE POLICY tenants_select ON tenants FOR SELECT TO durchschlag_app
  USING (id = app.current_tenant_id() AND app.can_read(id));
CREATE POLICY tenants_update ON tenants FOR UPDATE TO durchschlag_app
  USING (id = app.current_tenant_id() AND app.is_owner(id))
  WITH CHECK (id = app.current_tenant_id() AND app.is_owner(id));

-- memberships: every role sees the members of its tenant; only owners change them.
CREATE POLICY memberships_select ON memberships FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY memberships_insert ON memberships FOR INSERT TO durchschlag_app
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.is_owner(tenant_id));
CREATE POLICY memberships_update ON memberships FOR UPDATE TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.is_owner(tenant_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.is_owner(tenant_id));
CREATE POLICY memberships_delete ON memberships FOR DELETE TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.is_owner(tenant_id));

-- customers and invoices: read for every role of the tenant, write for owners and members.
CREATE POLICY customers_select ON customers FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY customers_insert ON customers FOR INSERT TO durchschlag_app
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));
CREATE POLICY customers_update ON customers FOR UPDATE TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));
CREATE POLICY customers_delete ON customers FOR DELETE TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));

CREATE POLICY invoices_select ON invoices FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY invoices_insert ON invoices FOR INSERT TO durchschlag_app
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));
CREATE POLICY invoices_update ON invoices FOR UPDATE TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));
CREATE POLICY invoices_delete ON invoices FOR DELETE TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));

-- Privileges of the runtime role: only what it needs. No TRUNCATE, no REFERENCES, no TRIGGER, nothing on
-- schema_migrations. UPDATE on tenants is limited to the name column.
GRANT USAGE ON SCHEMA public TO durchschlag_app;
GRANT SELECT ON tenants TO durchschlag_app;
GRANT UPDATE (name) ON tenants TO durchschlag_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON memberships, customers, invoices TO durchschlag_app;
