-- 0016: tenant policies in InitPlan form. See ADR-0018 and ADR-0008.
--
-- A policy such as `app.can_read(tenant_id)` passes a column into a STABLE function, so PostgreSQL
-- evaluates membership once per row. The planner then cannot walk an ordered index with LIMIT and
-- sorts the whole tenant. Wrapping the session functions in SELECT makes them InitPlans: evaluated
-- once per statement, independent of the row. Security meaning is unchanged: a row is still visible
-- only when its tenant is the current tenant AND the current user may read, write, or own it.
-- `tenants` uses `id` as the tenant key; the rewritten policies call the helpers with
-- `app.current_tenant_id()`, never with the row.

-- tenants
ALTER POLICY tenants_select ON tenants
  USING (id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY tenants_update ON tenants
  USING (id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())))
  WITH CHECK (id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())));

-- memberships
ALTER POLICY memberships_select ON memberships
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY memberships_insert ON memberships
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())));
ALTER POLICY memberships_update ON memberships
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())));
ALTER POLICY memberships_delete ON memberships
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())));

-- customers
ALTER POLICY customers_select ON customers
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY customers_insert ON customers
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));
ALTER POLICY customers_update ON customers
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));
ALTER POLICY customers_delete ON customers
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));

-- invoices
ALTER POLICY invoices_select ON invoices
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY invoices_insert ON invoices
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));
ALTER POLICY invoices_update ON invoices
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));
ALTER POLICY invoices_delete ON invoices
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));

-- invoice_counters
ALTER POLICY invoice_counters_select ON invoice_counters
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));

-- documents, jobs
ALTER POLICY documents_select ON documents
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY documents_insert ON documents
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));
ALTER POLICY jobs_select ON jobs
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY jobs_insert ON jobs
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));

-- templates, extractions
ALTER POLICY templates_select ON templates
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY templates_insert ON templates
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));
ALTER POLICY templates_update ON templates
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));
ALTER POLICY templates_delete ON templates
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_write(app.current_tenant_id())));
ALTER POLICY extractions_select ON extractions
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));

-- ai
ALTER POLICY ai_calls_select ON ai_calls
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY ai_budget_month_select ON ai_budget_month
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));

-- invites
ALTER POLICY invites_select ON invites
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())));
ALTER POLICY invites_delete ON invites
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())));

-- master data
ALTER POLICY tenant_master_data_select ON tenant_master_data
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY tenant_master_data_insert ON tenant_master_data
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())));
ALTER POLICY tenant_master_data_update ON tenant_master_data
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())));
ALTER POLICY master_data_audit_select ON master_data_audit
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())));

-- validations, number ranges, artifacts, audit
ALTER POLICY invoice_validations_select ON invoice_validations
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY number_range_prefixes_select ON number_range_prefixes
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY number_range_starts_select ON number_range_starts
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY invoice_artifacts_select ON invoice_artifacts
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY audit_log_select ON audit_log
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));

-- exports
ALTER POLICY exports_select ON exports
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
ALTER POLICY export_invoices_select ON export_invoices
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
