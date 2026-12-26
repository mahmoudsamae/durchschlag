-- 0019: the customer register (ADR-0020). Runs as durchschlag_migrator.
--   * the fields of a customer (contact, reference, defaults for new invoices, match key, archive);
--   * customer events in the audit chain: ids and the NAMES of changed fields, never a value;
--   * a correction (381) no longer copies Skonto or the invoice's own payment terms.
-- Row level security of customers stays as it is: enabled and forced (0002), InitPlan form (0016).

ALTER TABLE customers
  ADD COLUMN email           text CHECK (length(email) BETWEEN 3 AND 254),
  ADD COLUMN buyer_reference text CHECK (length(buyer_reference) BETWEEN 1 AND 200),
  ADD COLUMN reference_kind  text CHECK (reference_kind IN ('leitweg', 'own')),
  ADD COLUMN default_format  text NOT NULL DEFAULT 'zugferd' CHECK (default_format IN ('zugferd', 'xrechnung')),
  ADD COLUMN payment_days    integer CHECK (payment_days BETWEEN 0 AND 365),
  ADD COLUMN payment_terms   text CHECK (length(payment_terms) BETWEEN 1 AND 500 AND payment_terms !~ '#'),
  -- SkontoSchema of packages/core, validated in code.
  ADD COLUMN skonto          jsonb NOT NULL DEFAULT '[]'::jsonb
                             CHECK (jsonb_typeof(skonto) = 'array' AND jsonb_array_length(skonto) <= 2),
  -- customerMatchKey(name) of packages/core, written with the name. '' for rows that never went through the app.
  ADD COLUMN match_key       text NOT NULL DEFAULT '',
  -- A customer is archived, not deleted: invoices point at it (the foreign key of 0003 refuses the delete).
  ADD COLUMN archived_at     timestamptz,
  ADD CONSTRAINT customers_reference_with_kind CHECK ((buyer_reference IS NULL) = (reference_kind IS NULL)),
  ADD CONSTRAINT customers_leitweg_is_xrechnung CHECK (
    reference_kind IS DISTINCT FROM 'leitweg' OR (default_format = 'xrechnung' AND email IS NOT NULL));

CREATE INDEX customers_tenant_name_idx  ON customers (tenant_id, lower(name), id);
CREATE INDEX customers_tenant_match_idx ON customers (tenant_id, match_key);
CREATE INDEX customers_tenant_vat_idx   ON customers (tenant_id, vat_id) WHERE vat_id IS NOT NULL;
CREATE INDEX customers_name_trgm_idx    ON customers USING gin (name gin_trgm_ops);

-- ---------------------------------------------------------------------------------------------------------------
-- The audit chain (same pattern as 0013)
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE audit_log DROP CONSTRAINT audit_log_target_type_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_target_type_check
  CHECK (target_type IN ('invoice', 'artifact', 'user', 'tenant', 'range', 'export', 'customer'));

CREATE FUNCTION app.audit_customers() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_fields text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM app.audit_append(NEW.tenant_id, 'customer.created', 'customer', NEW.id, '{}'::jsonb);
    RETURN NULL;
  END IF;
  -- Names only. Grouped, so that the text stays within what an audit payload may hold.
  v_fields := pg_catalog.concat_ws(' ',
    CASE WHEN NEW.name IS DISTINCT FROM OLD.name THEN 'name' END,
    CASE WHEN NEW.address IS DISTINCT FROM OLD.address THEN 'address' END,
    CASE WHEN NEW.vat_id IS DISTINCT FROM OLD.vat_id THEN 'vatId' END,
    CASE WHEN NEW.email IS DISTINCT FROM OLD.email THEN 'email' END,
    CASE WHEN NEW.buyer_reference IS DISTINCT FROM OLD.buyer_reference
           OR NEW.reference_kind IS DISTINCT FROM OLD.reference_kind THEN 'reference' END,
    CASE WHEN NEW.default_format IS DISTINCT FROM OLD.default_format THEN 'format' END,
    CASE WHEN NEW.payment_days IS DISTINCT FROM OLD.payment_days
           OR NEW.payment_terms IS DISTINCT FROM OLD.payment_terms THEN 'payment' END,
    CASE WHEN NEW.skonto IS DISTINCT FROM OLD.skonto THEN 'skonto' END);
  IF v_fields <> '' THEN
    PERFORM app.audit_append(NEW.tenant_id, 'customer.updated', 'customer', NEW.id,
                             pg_catalog.jsonb_build_object('fields', v_fields));
  END IF;
  IF (OLD.archived_at IS NULL) IS DISTINCT FROM (NEW.archived_at IS NULL) THEN
    PERFORM app.audit_append(NEW.tenant_id,
      CASE WHEN NEW.archived_at IS NULL THEN 'customer.restored' ELSE 'customer.archived' END,
      'customer', NEW.id, '{}'::jsonb);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER customers_audit AFTER INSERT OR UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION app.audit_customers();
REVOKE ALL ON FUNCTION app.audit_customers() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------------------------
-- app.create_correction of 0012, with one change: a correction has no due date, so it has no Skonto and no payment
-- terms of its own either. CREATE OR REPLACE keeps the privileges.
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.create_correction(p_original uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_o      public.invoices%ROWTYPE;
  v_id     uuid;
BEGIN
  IF v_tenant IS NULL OR NOT app.can_write(v_tenant) THEN
    RAISE EXCEPTION 'not allowed to correct invoices of this tenant' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 500
     OR p_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'a correction needs a reason of 1 to 500 characters' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_o FROM public.invoices WHERE tenant_id = v_tenant AND id = p_original FOR UPDATE;
  IF NOT FOUND OR v_o.status NOT IN ('finalized', 'sent') OR v_o.document_type <> '380' THEN
    RAISE EXCEPTION 'only a finalized or sent invoice can be corrected' USING ERRCODE = '55000';
  END IF;

  SELECT c.id INTO v_id FROM public.invoices c WHERE c.tenant_id = v_tenant AND c.corrects_invoice_id = p_original;
  IF FOUND THEN
    RETURN v_id;
  END IF;

  INSERT INTO public.invoices (tenant_id, status, document_type, draft, customer_id, corrects_invoice_id,
                               correction_reason, line_total, allowance_total, charge_total, tax_exclusive,
                               tax_total, tax_inclusive, prepaid, rounding_amount, payable)
  VALUES (v_tenant, 'in_review', '381',
          (v_o.draft - 'dueDate' - 'skonto' - 'paymentTerms') || pg_catalog.jsonb_build_object(
            'documentType', '381',
            'issueDate', app.today_de()::text,
            'precedingInvoice', pg_catalog.jsonb_build_object('number', v_o.invoice_number,
                                                              'issueDate', v_o.draft ->> 'issueDate')),
          v_o.customer_id, p_original, pg_catalog.btrim(p_reason), v_o.line_total, v_o.allowance_total,
          v_o.charge_total, v_o.tax_exclusive, v_o.tax_total, v_o.tax_inclusive, v_o.prepaid, v_o.rounding_amount,
          v_o.payable)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
