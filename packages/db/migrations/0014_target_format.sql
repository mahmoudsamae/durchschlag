-- 0014: the target format per invoice (ADR-0017, amended in session 7.2b). Runs as durchschlag_migrator.
-- ZUGFeRD (EN 16931 profile) is always produced. XRechnung is an addition: chosen by the reviewer when the buyer
-- has an email and a reference, and required when the buyer reference is a Leitweg-ID (public sector).
-- Only the chosen formats are validated and rendered.

ALTER TABLE invoices ADD COLUMN with_xrechnung boolean NOT NULL DEFAULT false;
GRANT UPDATE (with_xrechnung) ON invoices TO durchschlag_app;

-- The choice is part of what was reviewed: it is locked with the content from `reviewed` on, and frozen with the
-- invoice (the guard of 0010 covers the content columns; this one covers the new column the same way).
CREATE FUNCTION app.invoices_format_fixed() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF NEW.with_xrechnung IS DISTINCT FROM OLD.with_xrechnung AND (
       OLD.status IN ('reviewed', 'validated', 'validation_failed', 'finalized', 'sent', 'cancelled')
       OR (OLD.status = 'failed' AND OLD.failed_origin = 'reviewed')) THEN
    RAISE EXCEPTION 'the target format of invoice % changes only while it is in review', OLD.id
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_c_format_fixed BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION app.invoices_format_fixed();
REVOKE ALL ON FUNCTION app.invoices_format_fixed() FROM PUBLIC;

-- artifacts_status = ready needs the ZUGFeRD PDF, and the XRechnung XML exactly when it was chosen.
CREATE OR REPLACE FUNCTION app.invoices_artifacts_status_guard() RETURNS trigger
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
  IF NEW.artifacts_status = 'ready' AND NOT (
       EXISTS (SELECT 1 FROM public.invoice_artifacts a
                WHERE a.tenant_id = OLD.tenant_id AND a.invoice_id = OLD.id AND a.kind = 'pdf')
       AND (OLD.with_xrechnung = EXISTS (SELECT 1 FROM public.invoice_artifacts a
                WHERE a.tenant_id = OLD.tenant_id AND a.invoice_id = OLD.id AND a.kind = 'xml'))) THEN
    RAISE EXCEPTION 'artifacts of invoice % are ready only with the files of its target format stored', OLD.id
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
