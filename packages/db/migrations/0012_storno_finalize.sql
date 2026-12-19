-- 0012: corrections (Storno) and the new app.finalize_invoice (ADR-0017). Runs as durchschlag_migrator.
-- Reuses what 0003 built: the status guard, the deferred number check, the rule that cancelling needs a finalized
-- 381. Replaced here: the numbering function (ranges, date order, seller snapshot, cancelling the original).

-- ---------------------------------------------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE invoices
  -- The invoice this correction (381) cancels, and why. Both or neither. Set only by app.create_correction.
  ADD COLUMN corrects_invoice_id uuid,
  ADD COLUMN correction_reason   text CHECK (length(btrim(correction_reason)) BETWEEN 1 AND 500
                                             AND correction_reason !~ '[[:cntrl:]]'),
  -- The cancelled invoice this draft was copied from ("Korrigierte Rechnung erstellen"). Set only by app.create_reissue.
  ADD COLUMN reissue_of_invoice_id uuid,
  ADD CONSTRAINT invoices_corrects_fk FOREIGN KEY (tenant_id, corrects_invoice_id) REFERENCES invoices (tenant_id, id),
  ADD CONSTRAINT invoices_reissue_fk  FOREIGN KEY (tenant_id, reissue_of_invoice_id) REFERENCES invoices (tenant_id, id),
  ADD CONSTRAINT invoices_correction_complete CHECK ((corrects_invoice_id IS NULL) = (correction_reason IS NULL)),
  ADD CONSTRAINT invoices_correction_is_381 CHECK (corrects_invoice_id IS NULL OR document_type = '381'),
  ADD CONSTRAINT invoices_reissue_is_380 CHECK (reissue_of_invoice_id IS NULL OR document_type = '380'),
  ADD CONSTRAINT invoices_not_own_correction CHECK (corrects_invoice_id <> id AND reissue_of_invoice_id <> id);

-- One correction per original and one reissue per cancelled invoice (a deleted draft frees the slot).
CREATE UNIQUE INDEX invoices_one_correction_idx ON invoices (tenant_id, corrects_invoice_id) WHERE corrects_invoice_id IS NOT NULL;
CREATE UNIQUE INDEX invoices_one_reissue_idx    ON invoices (tenant_id, reissue_of_invoice_id) WHERE reissue_of_invoice_id IS NOT NULL;

-- These references never change after the row exists (the app role has no column privilege on them either).
CREATE FUNCTION app.invoices_references_fixed() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF NEW.corrects_invoice_id IS DISTINCT FROM OLD.corrects_invoice_id
     OR NEW.correction_reason IS DISTINCT FROM OLD.correction_reason
     OR NEW.reissue_of_invoice_id IS DISTINCT FROM OLD.reissue_of_invoice_id THEN
    RAISE EXCEPTION 'the correction references of invoice % never change', OLD.id USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_b_references_fixed BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION app.invoices_references_fixed();

-- ---------------------------------------------------------------------------------------------------------------
-- Storno: a correction draft (381) from a finalized or sent invoice
-- ---------------------------------------------------------------------------------------------------------------

-- Today in Germany. Issue dates are German calendar dates, whatever the server's clock zone.
CREATE FUNCTION app.today_de() RETURNS date
  LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT (pg_catalog.now() AT TIME ZONE 'Europe/Berlin')::date $$;

-- Creates the correction draft of a finalized or sent invoice, prefilled from it, in review. Idempotent: an existing
-- correction of that invoice is returned. The draft names the original in BT-25/BT-26 from the original's own frozen
-- number and issue date, takes today as the issue date, and keeps the amounts positive (381 means "credit").
CREATE FUNCTION app.create_correction(p_original uuid, p_reason text) RETURNS uuid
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
          (v_o.draft - 'dueDate') || pg_catalog.jsonb_build_object(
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

-- "Korrigierte Rechnung erstellen": a new invoice draft (380) copied from a CANCELLED invoice, in review.
-- Idempotent: the existing reissue of that invoice is returned.
CREATE FUNCTION app.create_reissue(p_original uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_o      public.invoices%ROWTYPE;
  v_id     uuid;
BEGIN
  IF v_tenant IS NULL OR NOT app.can_write(v_tenant) THEN
    RAISE EXCEPTION 'not allowed to create invoices of this tenant' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_o FROM public.invoices WHERE tenant_id = v_tenant AND id = p_original FOR UPDATE;
  IF NOT FOUND OR v_o.status <> 'cancelled' OR v_o.document_type <> '380' THEN
    RAISE EXCEPTION 'only a cancelled invoice can be copied into a corrected one' USING ERRCODE = '55000';
  END IF;
  SELECT r.id INTO v_id FROM public.invoices r WHERE r.tenant_id = v_tenant AND r.reissue_of_invoice_id = p_original;
  IF FOUND THEN
    RETURN v_id;
  END IF;
  INSERT INTO public.invoices (tenant_id, status, document_type, draft, customer_id, reissue_of_invoice_id,
                               line_total, allowance_total, charge_total, tax_exclusive, tax_total, tax_inclusive,
                               prepaid, rounding_amount, payable)
  VALUES (v_tenant, 'in_review', '380',
          (v_o.draft - 'dueDate') || pg_catalog.jsonb_build_object('issueDate', app.today_de()::text),
          v_o.customer_id, p_original, v_o.line_total, v_o.allowance_total, v_o.charge_total, v_o.tax_exclusive,
          v_o.tax_total, v_o.tax_inclusive, v_o.prepaid, v_o.rounding_amount, v_o.payable)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- app.finalize_invoice, version 2. Same signature and result as 0003: the number text, or NULL when the invoice is
-- not (or no longer) validated (idempotent double click). Refusals raise SQLSTATE 55000 with a message that starts
-- with `finalize_refused:` followed by a code. In ONE transaction, in this order:
--   1. the range lock (per tenant and document type): finalizing, prefix and start number changes take turns;
--   2. the invoice row lock and the conditional status update validated -> finalized;
--   3. issue date checks (not in the future; not before the latest date of the range and year);
--   4. the seller snapshot: the master data that the last validation used, copied into the invoice;
--   5. the counter (a starting number applies to the first number of a range and year), then the number;
--   6. for a correction (381): its references are checked against the original, and the original becomes cancelled.
-- A rollback anywhere undoes everything: no number is burned.
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.finalize_invoice(p_invoice uuid) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant  uuid := app.current_tenant_id();
  v_kind    text;
  v_inv     public.invoices%ROWTYPE;
  v_issue   date;
  v_year    integer;
  v_last    date;
  v_master  jsonb;
  v_md_at   timestamptz;
  v_start   integer;
  v_number  integer;
  v_text    text;
  v_orig    public.invoices%ROWTYPE;
BEGIN
  IF v_tenant IS NULL OR NOT app.can_write(v_tenant) THEN
    RAISE EXCEPTION 'not allowed to finalize invoices of this tenant' USING ERRCODE = '42501';
  END IF;

  SELECT i.document_type INTO v_kind FROM public.invoices i WHERE i.tenant_id = v_tenant AND i.id = p_invoice;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM app.lock_range(v_tenant, v_kind);

  SELECT * INTO v_inv FROM public.invoices i WHERE i.tenant_id = v_tenant AND i.id = p_invoice FOR UPDATE;
  IF v_inv.status <> 'validated' THEN
    RETURN NULL;
  END IF;

  v_issue := (v_inv.draft ->> 'issueDate')::date;
  v_year  := pg_catalog.date_part('year', v_issue)::integer;
  IF v_issue > app.today_de() THEN
    RAISE EXCEPTION 'finalize_refused:future_date' USING ERRCODE = '55000';
  END IF;
  -- Numbers and dates of one range and year never run backwards. (An invoice of December finalized in January still
  -- takes the next number of the old year; it must not be older than the last one of that year.)
  SELECT c.last_issue_date INTO v_last
    FROM public.invoice_counters c WHERE c.tenant_id = v_tenant AND c.kind = v_kind AND c.year = v_year;
  IF v_last IS NOT NULL AND v_issue < v_last THEN
    RAISE EXCEPTION 'finalize_refused:date_before_last' USING ERRCODE = '55000';
  END IF;

  SELECT m.master, m.updated_at INTO v_master, v_md_at
    FROM public.tenant_master_data m WHERE m.tenant_id = v_tenant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'finalize_refused:no_master_data' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.invoice_validations v
                  WHERE v.tenant_id = v_tenant AND v.invoice_id = p_invoice AND v.round = v_inv.review_round
                    AND v.outcome = 'passed' AND v.master_updated_at = v_md_at) THEN
    RAISE EXCEPTION 'finalize_refused:master_data_changed' USING ERRCODE = '55000';
  END IF;

  IF v_inv.corrects_invoice_id IS NOT NULL THEN
    SELECT * INTO v_orig FROM public.invoices o
     WHERE o.tenant_id = v_tenant AND o.id = v_inv.corrects_invoice_id FOR UPDATE;
    IF NOT FOUND OR v_orig.status NOT IN ('finalized', 'sent') THEN
      RAISE EXCEPTION 'finalize_refused:original_not_cancellable' USING ERRCODE = '55000';
    END IF;
    IF v_inv.draft #>> '{precedingInvoice,number}' IS DISTINCT FROM v_orig.invoice_number
       OR v_inv.draft #>> '{precedingInvoice,issueDate}' IS DISTINCT FROM v_orig.draft ->> 'issueDate' THEN
      RAISE EXCEPTION 'finalize_refused:preceding_mismatch' USING ERRCODE = '55000';
    END IF;
  END IF;

  UPDATE public.invoices SET status = 'finalized', artifacts_status = 'pending', seller_snapshot = v_master
   WHERE tenant_id = v_tenant AND id = p_invoice;

  SELECT s.first_number INTO v_start FROM public.number_range_starts s
   WHERE s.tenant_id = v_tenant AND s.kind = v_kind AND s.year = v_year;
  INSERT INTO public.invoice_counters AS c (tenant_id, kind, year, last_number, last_issue_date)
  VALUES (v_tenant, v_kind, v_year, COALESCE(v_start, 1), v_issue)
  ON CONFLICT (tenant_id, kind, year) DO UPDATE
    SET last_number = c.last_number + 1, last_issue_date = GREATEST(c.last_issue_date, EXCLUDED.last_issue_date)
  RETURNING c.last_number INTO v_number;

  -- Four digits; from 10000 on the number simply gets longer (lpad would truncate it).
  v_text := app.range_prefix(v_tenant, v_kind, v_year) || '-' || v_year::text || '-' ||
            CASE WHEN v_number < 10000 THEN pg_catalog.lpad(v_number::text, 4, '0') ELSE v_number::text END;

  UPDATE public.invoices SET invoice_number = v_text, number_year = v_year
   WHERE tenant_id = v_tenant AND id = p_invoice;

  IF v_inv.corrects_invoice_id IS NOT NULL THEN
    UPDATE public.invoices SET status = 'cancelled', cancelled_by_invoice_id = p_invoice
     WHERE tenant_id = v_tenant AND id = v_inv.corrects_invoice_id;
  END IF;
  RETURN v_text;
END $$;

-- The number the next finalization of this invoice would get, for the confirm dialog. A preview: not reserved, and
-- another finalization may take it first. NULL for an invoice that has none to preview.
CREATE FUNCTION app.peek_next_number(p_invoice uuid) RETURNS text
  LANGUAGE sql STABLE SET search_path = ''
  AS $$
    SELECT app.range_prefix(i.tenant_id, i.document_type, y.year) || '-' || y.year::text || '-' ||
           CASE WHEN n.next < 10000 THEN pg_catalog.lpad(n.next::text, 4, '0') ELSE n.next::text END
      FROM public.invoices i
     CROSS JOIN LATERAL (SELECT pg_catalog.date_part('year', (i.draft ->> 'issueDate')::date)::integer AS year) y
     CROSS JOIN LATERAL (
       SELECT COALESCE(
         (SELECT c.last_number + 1 FROM public.invoice_counters c
           WHERE c.tenant_id = i.tenant_id AND c.kind = i.document_type AND c.year = y.year),
         (SELECT s.first_number FROM public.number_range_starts s
           WHERE s.tenant_id = i.tenant_id AND s.kind = i.document_type AND s.year = y.year),
         1) AS next) n
     WHERE i.tenant_id = app.current_tenant_id() AND i.id = p_invoice AND i.draft IS NOT NULL
       AND i.number_year IS NULL
  $$;

REVOKE ALL ON FUNCTION app.invoices_references_fixed(), app.today_de(), app.create_correction(uuid, text),
                       app.create_reissue(uuid), app.peek_next_number(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.today_de(), app.create_correction(uuid, text), app.create_reissue(uuid),
                          app.peek_next_number(uuid)
  TO durchschlag_app;
-- app.finalize_invoice keeps its 0003 privileges (CREATE OR REPLACE does not change them).
