-- 0021: demo sandboxes, one temporary tenant per visitor (ADR-0006). Runs as durchschlag_migrator.
--
-- A sandbox is an ordinary tenant with an ordinary owner. What makes it a demo is one row in `demo_sandboxes`, and that
-- row can only be written in the transaction that creates the tenant: a real tenant can never become a demo, so none
-- of the rules below, the deletion least of all, can ever apply to one.
--
-- Who may do what:
--   * the web app (durchschlag_app) starts a sandbox, takes upload and export slots and drives the seed of its own;
--   * the worker (durchschlag_worker) claims expired sandboxes and deletes them, only through the two functions at the
--     end. No runtime role has a privilege on the tables.

-- ---------------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE demo_sandboxes (
  -- No foreign key on purpose: the guards look this row up while the tenant is being deleted, so it goes last.
  tenant_id       uuid PRIMARY KEY,
  user_id         uuid NOT NULL UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  -- waiting: no seed slot yet (or never asked). seeding: holds a slot while the lease runs. ready: finished.
  seed_state      text NOT NULL DEFAULT 'waiting' CHECK (seed_state IN ('waiting', 'seeding', 'ready')),
  seed_until      timestamptz,
  -- Last time the visitor's page asked for a slot: somebody who left does not hold up the queue.
  seed_seen_at    timestamptz,
  -- True when the seed ended without everything (a service was down).
  seed_incomplete boolean NOT NULL DEFAULT false,
  -- Invoices (380) the seed finalized; they do not count as the visitor's own.
  seeded_invoices integer NOT NULL DEFAULT 0 CHECK (seeded_invoices >= 0),
  uploads_used    integer NOT NULL DEFAULT 0 CHECK (uploads_used >= 0),
  exports_used    integer NOT NULL DEFAULT 0 CHECK (exports_used >= 0),
  -- The lease of the worker that deletes this sandbox.
  purge_worker    text CHECK (length(purge_worker) BETWEEN 1 AND 100),
  purge_until     timestamptz,
  CONSTRAINT demo_sandboxes_seed_lease CHECK ((seed_state = 'seeding') = (seed_until IS NOT NULL)),
  CONSTRAINT demo_sandboxes_purge_lease CHECK ((purge_worker IS NULL) = (purge_until IS NULL))
);
CREATE INDEX demo_sandboxes_expires_idx ON demo_sandboxes (expires_at);

-- How many sandboxes exist. One row, changed by one conditional UPDATE, like the AI budgets (0007): concurrent starts
-- wait for the row lock and re-check the cap, so they cannot pass it together.
CREATE TABLE demo_capacity (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  live     integer NOT NULL DEFAULT 0 CHECK (live >= 0)
);
INSERT INTO demo_capacity DEFAULT VALUES;

-- Turnstile answers that already opened a sandbox (sha256). Cloudflare refuses a reused token only on a best-effort
-- basis; this makes it certain.
CREATE TABLE demo_tokens (
  token_hash bytea PRIMARY KEY CHECK (length(token_hash) = 32),
  used_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE demo_sandboxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_sandboxes FORCE ROW LEVEL SECURITY;
ALTER TABLE demo_capacity  ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_capacity  FORCE ROW LEVEL SECURITY;
ALTER TABLE demo_tokens    ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_tokens    FORCE ROW LEVEL SECURITY;

CREATE FUNCTION app.demo_sandboxes_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- created_at of a tenant is the start of the transaction that created it, and no runtime role can write it.
    IF NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = NEW.tenant_id AND t.created_at = pg_catalog.now()) THEN
      RAISE EXCEPTION 'a tenant becomes a demo sandbox only when it is created' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at > OLD.expires_at THEN
    RAISE EXCEPTION 'a demo sandbox keeps its tenant and is never extended' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER demo_sandboxes_guard BEFORE INSERT OR UPDATE ON demo_sandboxes
  FOR EACH ROW EXECUTE FUNCTION app.demo_sandboxes_guard();

CREATE FUNCTION app.is_demo_tenant(p_tenant uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$ SELECT EXISTS (SELECT 1 FROM public.demo_sandboxes d WHERE d.tenant_id = p_tenant) $$;

-- ---------------------------------------------------------------------------------------------------------------
-- The one exception to "never deleted": the rows of an expired sandbox that a worker has claimed for deletion.
-- Read from the table, not from a setting: there is nothing a caller could switch on. UPDATE stays forbidden.
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.demo_purge_allowed(p_tenant uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.demo_sandboxes d
                    WHERE d.tenant_id = p_tenant AND d.expires_at <= pg_catalog.now()
                      AND d.purge_until > pg_catalog.now())
  $$;

CREATE OR REPLACE FUNCTION app.append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  -- Two steps: a role without the right to call the function still gets the error below for an UPDATE.
  IF TG_OP = 'DELETE' THEN
    IF app.demo_purge_allowed(OLD.tenant_id) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION '% is append-only: rows are never changed or deleted', TG_TABLE_NAME USING ERRCODE = '55000';
END $$;

-- As in 0010; only the condition of the DELETE branch is new.
CREATE OR REPLACE FUNCTION app.invoices_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
DECLARE
  frozen boolean := OLD.status IN ('finalized', 'sent', 'cancelled');
  -- NEW: validated, in validation, or waiting for a retry of the validation: the content is what is being checked.
  locked boolean := OLD.status IN ('reviewed', 'validated', 'validation_failed')
                    OR (OLD.status = 'failed' AND OLD.failed_origin = 'reviewed');
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF frozen AND NOT app.demo_purge_allowed(OLD.tenant_id) THEN
      RAISE EXCEPTION 'invoice % is % and can never be deleted; issue a cancellation document (381) instead',
        OLD.id, OLD.status USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'the tenant and the id of an invoice never change' USING ERRCODE = '55000';
  END IF;

  IF (OLD.invoice_number IS NOT NULL AND NEW.invoice_number IS DISTINCT FROM OLD.invoice_number)
     OR (OLD.number_year IS NOT NULL AND NEW.number_year IS DISTINCT FROM OLD.number_year) THEN
    RAISE EXCEPTION 'invoice % already has the number %; it never changes', OLD.id, OLD.invoice_number
      USING ERRCODE = '55000';
  END IF;

  IF (frozen OR locked) AND (
       NEW.draft IS DISTINCT FROM OLD.draft
    OR NEW.document_type IS DISTINCT FROM OLD.document_type
    OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
    OR NEW.line_total IS DISTINCT FROM OLD.line_total
    OR NEW.allowance_total IS DISTINCT FROM OLD.allowance_total
    OR NEW.charge_total IS DISTINCT FROM OLD.charge_total
    OR NEW.tax_exclusive IS DISTINCT FROM OLD.tax_exclusive
    OR NEW.tax_total IS DISTINCT FROM OLD.tax_total
    OR NEW.tax_inclusive IS DISTINCT FROM OLD.tax_inclusive
    OR NEW.prepaid IS DISTINCT FROM OLD.prepaid
    OR NEW.rounding_amount IS DISTINCT FROM OLD.rounding_amount
    OR NEW.payable IS DISTINCT FROM OLD.payable
    OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
    IF frozen THEN
      RAISE EXCEPTION 'invoice % is % and its content can never change; issue a cancellation document (381) instead',
        OLD.id, OLD.status USING ERRCODE = '55000';
    END IF;
    RAISE EXCEPTION 'invoice % is % and its content changes only after it returns to review', OLD.id, OLD.status
      USING ERRCODE = '55000';
  END IF;

  -- NEW: the review stamp and the seller snapshot of a finalized invoice never change.
  IF frozen AND (
       NEW.seller_snapshot IS DISTINCT FROM OLD.seller_snapshot
    OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
    OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
    OR NEW.review_round IS DISTINCT FROM OLD.review_round) THEN
    RAISE EXCEPTION 'invoice % is % and its seller snapshot and review stamp never change', OLD.id, OLD.status
      USING ERRCODE = '55000';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT EXISTS (SELECT 1 FROM app.allowed_transitions() t
                    WHERE t.from_status = OLD.status AND t.to_status = NEW.status) THEN
      RAISE EXCEPTION 'illegal status change % -> % for invoice %', OLD.status, NEW.status, OLD.id
        USING ERRCODE = '55000';
    END IF;
    IF NEW.status = 'failed' AND NEW.failed_origin IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'failed_origin must be %, the state the invoice failed in', OLD.status USING ERRCODE = '55000';
    END IF;
    IF OLD.status = 'failed' AND NEW.status IS DISTINCT FROM OLD.failed_origin THEN
      RAISE EXCEPTION 'a retry must return to %, where the invoice failed', OLD.failed_origin USING ERRCODE = '55000';
    END IF;
    IF NEW.status = 'cancelled' AND NOT EXISTS (
         SELECT 1 FROM public.invoices c
          WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.cancelled_by_invoice_id
            AND c.document_type = '381' AND c.status IN ('finalized', 'sent')) THEN
      RAISE EXCEPTION 'cancelling invoice % needs a finalized cancellation document (381)', OLD.id
        USING ERRCODE = '55000';
    END IF;
  ELSIF NEW.failed_origin IS DISTINCT FROM OLD.failed_origin
     OR NEW.cancelled_by_invoice_id IS DISTINCT FROM OLD.cancelled_by_invoice_id THEN
    RAISE EXCEPTION 'failed_origin and cancelled_by_invoice_id change only together with the status'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END $$;

-- As in 0020; only the first condition of the DELETE branch is new.
CREATE OR REPLACE FUNCTION app.incoming_invoices_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
DECLARE
  -- Everything else is what was received, and never changes.
  v_mutable constant text[] := ARRAY['status', 'checked_at', 'checked_by', 'paid_at', 'paid_by', 'bank_confirmed',
                                     'bank_confirmed_at', 'bank_confirmed_by', 'verdict'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF app.demo_purge_allowed(OLD.tenant_id) THEN
      RETURN OLD;
    END IF;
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

-- ---------------------------------------------------------------------------------------------------------------
-- Isolation: a demo user belongs to its own sandbox and to nothing else, and nobody else belongs to a sandbox
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.demo_memberships_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.demo_sandboxes d
              WHERE (d.user_id = NEW.user_id OR d.tenant_id = NEW.tenant_id)
                AND (d.user_id <> NEW.user_id OR d.tenant_id <> NEW.tenant_id)) THEN
    RAISE EXCEPTION 'a demo user and a demo sandbox belong only to each other' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER memberships_demo_guard BEFORE INSERT OR UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION app.demo_memberships_guard();

ALTER TABLE sessions ADD COLUMN kind text NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'demo'));

CREATE FUNCTION app.demo_sessions_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant  uuid;
  v_expires timestamptz;
BEGIN
  SELECT d.tenant_id, d.expires_at INTO v_tenant, v_expires FROM public.demo_sandboxes d WHERE d.user_id = NEW.user_id;
  IF FOUND <> (NEW.kind = 'demo') THEN
    RAISE EXCEPTION 'a demo session belongs to a demo user, and only to one' USING ERRCODE = '42501';
  END IF;
  IF FOUND AND (NEW.tenant_id IS DISTINCT FROM v_tenant OR NEW.expires_at > v_expires) THEN
    RAISE EXCEPTION 'a demo session stays in its sandbox and ends with it' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sessions_demo_guard BEFORE INSERT OR UPDATE OF user_id, tenant_id, kind, expires_at ON sessions
  FOR EACH ROW EXECUTE FUNCTION app.demo_sessions_guard();

-- No invitation and no Stripe customer for a sandbox.
CREATE FUNCTION app.refuse_demo_tenant() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF app.is_demo_tenant(NEW.tenant_id) THEN
    RAISE EXCEPTION 'not available in a demo sandbox' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invites_no_demo BEFORE INSERT ON invites
  FOR EACH ROW EXECUTE FUNCTION app.refuse_demo_tenant();
CREATE TRIGGER billing_customers_no_demo BEFORE INSERT ON billing_customers
  FOR EACH ROW EXECUTE FUNCTION app.refuse_demo_tenant();

-- Demo users have an address of this domain, which cannot receive mail (RFC 2606). A mail to it is dropped without an
-- error, so the sign-in form answers as for every other address (ADR-0016, no enumeration).
CREATE FUNCTION app.outbox_drop_demo() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF NEW.email LIKE '%@sandbox.invalid' THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER email_outbox_drop_demo BEFORE INSERT ON email_outbox
  FOR EACH ROW EXECUTE FUNCTION app.outbox_drop_demo();

-- As in 0007; only the line about the sandbox is new.
CREATE OR REPLACE FUNCTION app.reserve_ai(p_micros bigint, p_tenant_month_cap bigint, p_global_day_cap bigint) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
  DECLARE
    v_tenant uuid := app.current_tenant_id();
    v_day    date := (pg_catalog.now() AT TIME ZONE 'UTC')::date;
    v_month  date := pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC')::date;
    v_rows   integer;
    v_id     uuid;
  BEGIN
    IF v_tenant IS NULL OR NOT app.job_lease_held(v_tenant) THEN
      RAISE EXCEPTION 'reserve_ai needs a held job lease' USING ERRCODE = '42501';
    END IF;
    IF p_micros IS NULL OR p_micros <= 0 OR p_tenant_month_cap IS NULL OR p_tenant_month_cap < 0
       OR p_global_day_cap IS NULL OR p_global_day_cap < 0 THEN
      RAISE EXCEPTION 'reserve_ai: amount must be positive and caps not negative' USING ERRCODE = '22023';
    END IF;

    -- A demo sandbox has no AI budget, whatever the worker is configured to do.
    IF app.is_demo_tenant(v_tenant) THEN RETURN NULL; END IF;

    INSERT INTO public.ai_budget_day (day) VALUES (v_day) ON CONFLICT (day) DO NOTHING;
    INSERT INTO public.ai_budget_month (tenant_id, month) VALUES (v_tenant, v_month)
      ON CONFLICT (tenant_id, month) DO NOTHING;

    UPDATE public.ai_budget_day
       SET reserved_micros = reserved_micros + p_micros
     WHERE day = v_day AND reserved_micros + spent_micros + p_micros <= p_global_day_cap;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN RETURN NULL; END IF;

    UPDATE public.ai_budget_month
       SET reserved_micros = reserved_micros + p_micros
     WHERE tenant_id = v_tenant AND month = v_month
       AND reserved_micros + spent_micros + p_micros <= p_tenant_month_cap;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      UPDATE public.ai_budget_day SET reserved_micros = reserved_micros - p_micros WHERE day = v_day;
      RETURN NULL;
    END IF;

    INSERT INTO public.ai_reservations (tenant_id, day, month, micros)
    VALUES (v_tenant, v_day, v_month, p_micros)
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Queue: jobs of real companies run before jobs of sandboxes. The database decides, never the caller.
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE jobs ADD COLUMN priority smallint NOT NULL DEFAULT 0;

CREATE FUNCTION app.jobs_priority() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  NEW.priority := CASE WHEN app.is_demo_tenant(NEW.tenant_id) THEN 10 ELSE 0 END;
  RETURN NEW;
END $$;
CREATE TRIGGER jobs_priority BEFORE INSERT ON jobs
  FOR EACH ROW EXECUTE FUNCTION app.jobs_priority();

DROP INDEX jobs_ready_idx;
CREATE INDEX jobs_ready_idx ON jobs (priority, run_after, created_at) WHERE status IN ('queued', 'failed');

-- As in 0004; only the order is new.
CREATE OR REPLACE FUNCTION app.claim_jobs(p_worker text, p_limit integer, p_lease_seconds integer)
  RETURNS TABLE (job_id uuid, tenant_id uuid, type text, attempt integer)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF p_worker IS NULL OR pg_catalog.length(p_worker) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'claim_jobs: worker id must have 1 to 100 characters' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'claim_jobs: limit must be between 1 and 100' USING ERRCODE = '22023';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 1 AND 3600 THEN
    RAISE EXCEPTION 'claim_jobs: lease must be between 1 and 3600 seconds' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH picked AS (
    SELECT j.id
      FROM public.jobs j
     WHERE (j.status IN ('queued', 'failed') AND j.run_after <= pg_catalog.now())
        OR (j.status = 'running' AND j.locked_until < pg_catalog.now())
     ORDER BY j.priority, j.run_after, j.created_at
     LIMIT p_limit
       FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.jobs j
       SET status       = CASE WHEN j.status = 'running' AND j.attempts >= j.max_attempts THEN 'dead' ELSE 'running' END,
           attempts     = CASE WHEN j.status = 'running' AND j.attempts >= j.max_attempts THEN j.attempts ELSE j.attempts + 1 END,
           locked_by    = CASE WHEN j.status = 'running' AND j.attempts >= j.max_attempts THEN NULL ELSE p_worker END,
           locked_until = CASE WHEN j.status = 'running' AND j.attempts >= j.max_attempts THEN NULL
                               ELSE pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds) END,
           last_error   = CASE WHEN j.status = 'running' AND j.attempts >= j.max_attempts THEN 'lease_expired' ELSE j.last_error END
      FROM picked
     WHERE j.id = picked.id
    RETURNING j.id, j.tenant_id, j.type, j.attempts, j.status
  )
  SELECT upd.id, upd.tenant_id, upd.type, upd.attempts FROM upd WHERE upd.status = 'running';
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Sessions: a demo session has no idle limit (the visitor could not sign in again) and ends with its sandbox
-- ---------------------------------------------------------------------------------------------------------------

DROP FUNCTION auth.resolve_session(bytea, integer);
-- As in 0008, plus the kind and the absolute end of the session.
CREATE FUNCTION auth.resolve_session(p_hash bytea, p_idle_seconds integer)
  RETURNS TABLE (user_id uuid, email text, tenant_id uuid, role text, authenticated_at timestamptz,
                 kind text, expires_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_user uuid; v_tenant uuid; v_auth timestamptz; v_seen timestamptz; v_email text; v_role text;
        v_kind text; v_expires timestamptz;
BEGIN
  SELECT s.user_id, s.tenant_id, s.authenticated_at, s.last_seen_at, s.kind, s.expires_at
    INTO v_user, v_tenant, v_auth, v_seen, v_kind, v_expires
    FROM public.sessions s
   WHERE s.id_hash = p_hash AND s.expires_at > now()
     AND (s.kind = 'demo' OR s.last_seen_at > now() - make_interval(secs => p_idle_seconds));
  IF NOT FOUND THEN RETURN; END IF;
  IF v_seen < now() - interval '1 minute' THEN
    UPDATE public.sessions s SET last_seen_at = now() WHERE s.id_hash = p_hash;
  END IF;
  SELECT u.email INTO v_email FROM public.users u WHERE u.id = v_user;
  IF v_tenant IS NOT NULL THEN
    SELECT m.role INTO v_role FROM public.memberships m
     WHERE m.tenant_id = v_tenant AND m.user_id = v_user AND (m.role <> 'advisor' OR m.advisor_expires_at > now());
    IF v_role IS NULL THEN v_tenant := NULL; END IF;
  END IF;
  RETURN QUERY SELECT v_user, v_email, v_tenant, v_role, v_auth, v_kind, v_expires;
END $$;

-- As in 0008. New: demo sessions have no idle limit; the buckets of demo starts (prefix `d:`) go as soon as their
-- one-hour window is over, and used Turnstile tokens after an hour (they are valid for five minutes).
CREATE OR REPLACE FUNCTION auth.purge_expired(p_idle_seconds integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_total integer := 0; v_n integer;
BEGIN
  DELETE FROM public.login_tokens WHERE expires_at < now() - interval '1 day';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.sessions WHERE expires_at < now()
     OR (kind = 'user' AND last_seen_at < now() - make_interval(secs => p_idle_seconds));
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.rate_limits WHERE window_start < now() - interval '1 day'
     OR (bucket LIKE 'd:%' AND window_start <= now() - interval '1 hour');
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.demo_tokens WHERE used_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.email_outbox WHERE created_at < now() - interval '1 day';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.invites WHERE accepted_at < now() - interval '30 days' OR expires_at < now() - interval '30 days';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  RETURN v_total;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Starting a sandbox
-- ---------------------------------------------------------------------------------------------------------------

-- One transaction, one winner per token. The caller has already asked Cloudflare about the token. In this order: the
-- token is used up, the client's bucket is counted, a place is taken, then tenant, user, membership and session are
-- made. Returns 'started', 'token_used', 'ip_limited' or 'busy'; only 'started' leaves anything behind but counters.
-- "busy" gives the attempt back to the client: it is not their fault. `p_previous` is the session of the browser: if
-- it is a demo session its sandbox ends now ("Neu starten").
CREATE FUNCTION auth.start_demo(p_token_hash bytea, p_ip_bucket text, p_session_hash bytea, p_previous bytea,
                                p_company text, p_ip_max integer, p_window_seconds integer, p_ttl_seconds integer,
                                p_max_live integer)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant  uuid;
  v_user    uuid := pg_catalog.gen_random_uuid();
  v_old     uuid;
  v_expires timestamptz := pg_catalog.now() + pg_catalog.make_interval(secs => p_ttl_seconds);
BEGIN
  IF p_ip_bucket IS NULL OR p_ip_bucket NOT LIKE 'd:%' OR p_ttl_seconds IS NULL OR p_ttl_seconds NOT BETWEEN 60 AND 86400 THEN
    RAISE EXCEPTION 'start_demo: invalid bucket or lifetime' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.demo_tokens (token_hash) VALUES (p_token_hash) ON CONFLICT (token_hash) DO NOTHING;
  IF NOT FOUND THEN RETURN 'token_used'; END IF;
  IF NOT auth.hit(p_ip_bucket, p_ip_max, p_window_seconds) THEN RETURN 'ip_limited'; END IF;

  UPDATE public.demo_capacity SET live = live + 1 WHERE live < p_max_live;
  IF NOT FOUND THEN
    UPDATE public.rate_limits SET hits = hits - 1
     WHERE bucket = p_ip_bucket
       AND window_start = pg_catalog.to_timestamp(pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.now())
                            / p_window_seconds) * p_window_seconds);
    RETURN 'busy';
  END IF;

  INSERT INTO public.tenants (name) VALUES (p_company) RETURNING id INTO v_tenant;
  INSERT INTO public.demo_sandboxes (tenant_id, user_id, expires_at) VALUES (v_tenant, v_user, v_expires);
  INSERT INTO public.users (id, email, last_tenant_id) VALUES (v_user, 'demo-' || v_user::text || '@sandbox.invalid', v_tenant);
  INSERT INTO public.memberships (tenant_id, user_id, role) VALUES (v_tenant, v_user, 'owner');
  INSERT INTO public.sessions (id_hash, user_id, tenant_id, expires_at, kind)
  VALUES (p_session_hash, v_user, v_tenant, v_expires, 'demo');

  SELECT s.user_id INTO v_old FROM public.sessions s WHERE s.id_hash = p_previous AND s.kind = 'demo';
  IF FOUND THEN
    DELETE FROM public.sessions s WHERE s.user_id = v_old;
    UPDATE public.demo_sandboxes d SET expires_at = pg_catalog.now()
     WHERE d.user_id = v_old AND d.expires_at > pg_catalog.now();
  END IF;
  RETURN 'started';
END $$;

-- Ends a demo session and its sandbox: signing out, or signing in with a real account. False for any other session.
CREATE FUNCTION auth.end_demo(p_hash bytea) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_user uuid;
BEGIN
  SELECT s.user_id INTO v_user FROM public.sessions s WHERE s.id_hash = p_hash AND s.kind = 'demo';
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM public.sessions s WHERE s.user_id = v_user;
  UPDATE public.demo_sandboxes d SET expires_at = pg_catalog.now()
   WHERE d.user_id = v_user AND d.expires_at > pg_catalog.now();
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Inside a sandbox (tenant context). No row = not a demo.
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.demo_sandbox()
  RETURNS TABLE (expires_at timestamptz, seed_state text, seed_incomplete boolean, own_invoices integer,
                 uploads_used integer, exports_used integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT d.expires_at, d.seed_state, d.seed_incomplete,
           GREATEST(0, (SELECT pg_catalog.count(*)::integer FROM public.audit_log a
                         WHERE a.tenant_id = d.tenant_id AND a.action = 'invoice.finalized' AND a.payload ->> 'type' = '380')
                       - d.seeded_invoices),
           d.uploads_used, d.exports_used
      FROM public.demo_sandboxes d
     WHERE d.tenant_id = app.current_tenant_id()
       AND (app.can_read(app.current_tenant_id()) OR app.job_lease_held(app.current_tenant_id()))
  $$;

-- Takes one of p_max uploads or exports of the current sandbox: one conditional UPDATE. Always true for a real
-- company, which has no such limit.
CREATE FUNCTION app.take_demo_slot(p_kind text, p_max integer) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_tenant uuid := app.current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR NOT app.can_read(v_tenant) THEN
    RAISE EXCEPTION 'not a member of this tenant' USING ERRCODE = '42501';
  END IF;
  IF NOT app.is_demo_tenant(v_tenant) THEN RETURN true; END IF;
  IF p_kind = 'upload' THEN
    UPDATE public.demo_sandboxes SET uploads_used = uploads_used + 1 WHERE tenant_id = v_tenant AND uploads_used < p_max;
  ELSIF p_kind = 'export' THEN
    UPDATE public.demo_sandboxes SET exports_used = exports_used + 1 WHERE tenant_id = v_tenant AND exports_used < p_max;
  ELSE
    RAISE EXCEPTION 'unknown demo slot' USING ERRCODE = '22023';
  END IF;
  RETURN FOUND;
END $$;

-- Gives an upload slot back when the file was refused before it was stored.
CREATE FUNCTION app.release_demo_upload() RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF app.can_read(app.current_tenant_id()) THEN
    UPDATE public.demo_sandboxes SET uploads_used = uploads_used - 1
     WHERE tenant_id = app.current_tenant_id() AND uploads_used > 0;
  END IF;
END $$;

-- The seed of the current sandbox asks to work, or to go on working. At most p_max sandboxes seed at the same time;
-- the others wait, oldest first. A lease that is not renewed frees the slot, and a visitor whose page has not asked
-- for 15 seconds does not hold up those behind them. Returns 'seeding', 'waiting', 'ready' or 'none' (not a demo).
CREATE FUNCTION app.take_seed_slot(p_max integer, p_lease_seconds integer) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_me     public.demo_sandboxes%ROWTYPE;
  v_taken  integer;
BEGIN
  IF v_tenant IS NULL OR NOT app.can_write(v_tenant) THEN
    RAISE EXCEPTION 'not a member of this tenant' USING ERRCODE = '42501';
  END IF;
  -- One decision at a time, so two sandboxes cannot take the last slot together. Before the row, always in this order.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('demo-seed', 0));
  SELECT * INTO v_me FROM public.demo_sandboxes d WHERE d.tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  IF v_me.seed_state = 'ready' THEN RETURN 'ready'; END IF;

  IF v_me.seed_state <> 'seeding' OR v_me.seed_until <= pg_catalog.now() THEN
    SELECT pg_catalog.count(*) INTO v_taken FROM public.demo_sandboxes d
     WHERE d.tenant_id <> v_tenant AND d.expires_at > pg_catalog.now()
       AND ((d.seed_state = 'seeding' AND d.seed_until > pg_catalog.now())
         OR (d.seed_state <> 'ready' AND d.seed_seen_at > pg_catalog.now() - interval '15 seconds'
             AND (d.created_at, d.tenant_id) < (v_me.created_at, v_tenant)));
    IF v_taken >= p_max THEN
      UPDATE public.demo_sandboxes SET seed_state = 'waiting', seed_until = NULL, seed_seen_at = pg_catalog.now()
       WHERE tenant_id = v_tenant;
      RETURN 'waiting';
    END IF;
  END IF;
  UPDATE public.demo_sandboxes
     SET seed_state = 'seeding', seed_seen_at = pg_catalog.now(),
         seed_until = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds)
   WHERE tenant_id = v_tenant;
  RETURN 'seeding';
END $$;

CREATE FUNCTION app.finish_seed(p_invoices integer, p_incomplete boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_tenant uuid := app.current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR NOT app.can_write(v_tenant) THEN
    RAISE EXCEPTION 'not a member of this tenant' USING ERRCODE = '42501';
  END IF;
  UPDATE public.demo_sandboxes
     SET seed_state = 'ready', seed_until = NULL, seeded_invoices = p_invoices, seed_incomplete = p_incomplete
   WHERE tenant_id = v_tenant AND seed_state <> 'ready';
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Deleting a sandbox (worker role only)
-- ---------------------------------------------------------------------------------------------------------------

-- Claims one sandbox that expired at least p_grace_seconds ago (requests that were running at that moment have
-- finished), ends its sessions and drops its jobs. A sandbox with a running job is left for the next round. NULL:
-- nothing to do. After a crash the lease runs out and the next claim takes the same sandbox again.
CREATE FUNCTION app.claim_expired_demo(p_worker text, p_lease_seconds integer, p_grace_seconds integer) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_tenant uuid; v_user uuid;
BEGIN
  IF p_worker IS NULL OR pg_catalog.length(p_worker) NOT BETWEEN 1 AND 100
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 1 AND 3600
     OR p_grace_seconds IS NULL OR p_grace_seconds < 0 THEN
    RAISE EXCEPTION 'claim_expired_demo: invalid worker, lease or grace' USING ERRCODE = '22023';
  END IF;
  SELECT d.tenant_id, d.user_id INTO v_tenant, v_user FROM public.demo_sandboxes d
   WHERE d.expires_at <= pg_catalog.now() - pg_catalog.make_interval(secs => p_grace_seconds)
     AND (d.purge_until IS NULL OR d.purge_until <= pg_catalog.now())
     AND NOT EXISTS (SELECT 1 FROM public.jobs j
                      WHERE j.tenant_id = d.tenant_id AND j.status = 'running' AND j.locked_until > pg_catalog.now())
   ORDER BY d.expires_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;

  DELETE FROM public.sessions s WHERE s.user_id = v_user;
  -- Waits for a worker that is claiming one of these jobs right now, and then leaves that job alone.
  DELETE FROM public.jobs j WHERE j.tenant_id = v_tenant
     AND NOT (j.status = 'running' AND j.locked_until > pg_catalog.now());
  IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.tenant_id = v_tenant) THEN RETURN NULL; END IF;

  UPDATE public.demo_sandboxes
     SET purge_worker = p_worker, purge_until = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds)
   WHERE tenant_id = v_tenant;
  RETURN v_tenant;
END $$;

-- The only way a sandbox is deleted. Refuses (55000) everything but an expired sandbox that THIS worker has claimed
-- and whose claim has not run out. One transaction: all rows of the tenant (cascade), its audit log, its user, the
-- sandbox itself and its place in the capacity.
CREATE FUNCTION app.purge_demo_sandbox(p_tenant uuid, p_worker text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_user uuid;
BEGIN
  SELECT d.user_id INTO v_user FROM public.demo_sandboxes d
   WHERE d.tenant_id = p_tenant AND d.expires_at <= pg_catalog.now()
     AND d.purge_worker = p_worker AND d.purge_until > pg_catalog.now()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not an expired demo sandbox claimed by this worker' USING ERRCODE = '55000';
  END IF;
  DELETE FROM public.tenants     WHERE id = p_tenant;
  DELETE FROM public.audit_log   WHERE tenant_id = p_tenant;
  DELETE FROM public.audit_heads WHERE tenant_id = p_tenant;
  DELETE FROM public.users       WHERE id = v_user;
  -- Last: until here the guards need this row to allow the deletion.
  DELETE FROM public.demo_sandboxes WHERE tenant_id = p_tenant;
  UPDATE public.demo_capacity SET live = live - 1;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION app.demo_sandboxes_guard(), app.is_demo_tenant(uuid), app.demo_purge_allowed(uuid),
                       app.demo_memberships_guard(), app.demo_sessions_guard(), app.refuse_demo_tenant(),
                       app.outbox_drop_demo(), app.jobs_priority(), auth.resolve_session(bytea, integer),
                       auth.start_demo(bytea, text, bytea, bytea, text, integer, integer, integer, integer),
                       auth.end_demo(bytea), app.demo_sandbox(), app.take_demo_slot(text, integer),
                       app.release_demo_upload(), app.take_seed_slot(integer, integer), app.finish_seed(integer, boolean),
                       app.claim_expired_demo(text, integer, integer), app.purge_demo_sandbox(uuid, text)
  FROM PUBLIC;
-- demo_purge_allowed: the invoice guard runs with the rights of whoever deletes a draft, and asks it.
GRANT EXECUTE ON FUNCTION auth.resolve_session(bytea, integer),
                          auth.start_demo(bytea, text, bytea, bytea, text, integer, integer, integer, integer),
                          auth.end_demo(bytea), app.demo_sandbox(), app.take_demo_slot(text, integer),
                          app.release_demo_upload(), app.take_seed_slot(integer, integer),
                          app.finish_seed(integer, boolean), app.demo_purge_allowed(uuid)
  TO durchschlag_app;
GRANT EXECUTE ON FUNCTION app.demo_sandbox(), app.claim_expired_demo(text, integer, integer),
                          app.purge_demo_sandbox(uuid, text)
  TO durchschlag_worker;
