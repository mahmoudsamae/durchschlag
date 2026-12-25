-- 0017: plans and Stripe subscriptions, test mode only (ADR-0019). Runs as durchschlag_migrator.
--
-- Who may do what:
--   * the web app (durchschlag_app) links a customer (owner only) and puts verified webhook events into the inbox
--     `stripe_events`, together with the job that handles them. It can NOT write a subscription.
--   * the worker (durchschlag_worker) applies the state it fetched from Stripe, only while it holds the lease of a
--     `billing_sync` job of that tenant.
-- No card data, no address, no amount is stored: Stripe holds them.

-- ---------------------------------------------------------------------------------------------------------------
-- Job type `billing_sync`
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE jobs DROP CONSTRAINT jobs_type_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_type_check
  CHECK (type IN ('noop', 'convert', 'extract', 'validate', 'render_artifacts', 'export', 'billing_sync'));

-- ---------------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------------

-- One Stripe customer per company, for good: the first link wins.
CREATE TABLE billing_customers (
  tenant_id          uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  stripe_customer_id text NOT NULL UNIQUE CHECK (stripe_customer_id ~ '^cus_[A-Za-z0-9]{1,100}$'),
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- The latest state of the company's subscription as Stripe told us when we asked. No row = never subscribed = Free.
CREATE TABLE subscriptions (
  tenant_id              uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  stripe_subscription_id text NOT NULL CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]{1,100}$'),
  -- Exactly PLAN_IDS and SUBSCRIPTION_STATUSES of packages/core (a test compares both).
  plan                   text NOT NULL CHECK (plan IN ('free', 'pro')),
  status                 text NOT NULL CHECK (status IN ('active', 'trialing', 'past_due', 'canceled', 'unpaid',
                                                         'incomplete', 'incomplete_expired', 'paused')),
  current_period_end     timestamptz,
  cancel_at              timestamptz,
  -- When we first saw `past_due`: the grace period counts from here.
  past_due_since         timestamptz,
  -- Database time just before Stripe was asked. An answer to an older question never replaces a newer one.
  fetched_at             timestamptz NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subscriptions_past_due CHECK ((status = 'past_due') = (past_due_since IS NOT NULL))
);
CREATE TRIGGER subscriptions_touch BEFORE UPDATE ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- The inbox: one row per verified webhook event of a known customer. The id makes a replay a no-op.
CREATE TABLE stripe_events (
  event_id           text PRIMARY KEY CHECK (event_id ~ '^evt_[A-Za-z0-9_]{1,150}$'),
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  type               text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_.]{0,99}$'),
  stripe_customer_id text NOT NULL,
  -- Stripe's time. For people who look into a problem; no decision uses it.
  created            timestamptz NOT NULL,
  received_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stripe_events_tenant_idx ON stripe_events (tenant_id, received_at);

ALTER TABLE billing_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_customers FORCE ROW LEVEL SECURITY;
ALTER TABLE subscriptions     ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions     FORCE ROW LEVEL SECURITY;
ALTER TABLE stripe_events     ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events     FORCE ROW LEVEL SECURITY;

-- Every role of the company may know its plan; only owners see the customer id. Nobody reads the inbox at runtime.
CREATE POLICY subscriptions_select ON subscriptions FOR SELECT TO durchschlag_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
CREATE POLICY billing_customers_select ON billing_customers FOR SELECT TO durchschlag_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_owner(app.current_tenant_id())));
-- Worker: the tenant of the job it holds (the plan decides the AI budget; the customer id is what it asks Stripe for).
CREATE POLICY subscriptions_worker_select ON subscriptions FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id));
CREATE POLICY billing_customers_worker_select ON billing_customers FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id));
GRANT SELECT ON subscriptions, billing_customers TO durchschlag_app, durchschlag_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- Web app: link the customer, receive an event
-- ---------------------------------------------------------------------------------------------------------------

-- Owner only. Returns the customer the company has: the new one, or the one it already had (two clicks at once).
CREATE FUNCTION app.link_stripe_customer(p_customer text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant   uuid := app.current_tenant_id();
  v_customer text;
BEGIN
  IF v_tenant IS NULL OR NOT app.is_owner(v_tenant) THEN
    RAISE EXCEPTION 'only an owner manages billing' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.billing_customers (tenant_id, stripe_customer_id) VALUES (v_tenant, p_customer)
    ON CONFLICT (tenant_id) DO NOTHING;
  SELECT c.stripe_customer_id INTO v_customer FROM public.billing_customers c WHERE c.tenant_id = v_tenant;
  RETURN v_customer;
END $$;

-- Puts a VERIFIED webhook event into the inbox and queues its job, in one transaction. The company is the one the
-- customer belongs to; nothing in the event can name another. Returns 'queued', 'duplicate' or 'unknown_customer'.
-- All a caller can achieve here is that the worker asks Stripe again.
CREATE FUNCTION app.receive_stripe_event(p_event text, p_type text, p_customer text, p_created timestamptz) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT c.tenant_id INTO v_tenant FROM public.billing_customers c WHERE c.stripe_customer_id = p_customer;
  IF NOT FOUND THEN
    RETURN 'unknown_customer';
  END IF;
  INSERT INTO public.stripe_events (event_id, tenant_id, type, stripe_customer_id, created)
  VALUES (p_event, v_tenant, p_type, p_customer, p_created)
  ON CONFLICT (event_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;
  INSERT INTO public.jobs (tenant_id, type, dedupe_key, max_attempts)
  VALUES (v_tenant, 'billing_sync', p_event, 8)
  ON CONFLICT (tenant_id, type, dedupe_key) DO NOTHING;
  RETURN 'queued';
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Worker: apply the state it fetched. The only way a subscription changes.
-- ---------------------------------------------------------------------------------------------------------------

-- Returns 'applied', or 'stale' when a later question to Stripe was answered already.
CREATE FUNCTION app.apply_subscription(p_customer text, p_subscription text, p_plan text, p_status text,
                                       p_period_end timestamptz, p_cancel_at timestamptz, p_fetched_at timestamptz)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_now    timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_tenant IS NULL OR NOT app.job_lease_held(v_tenant) OR app.current_job_type() <> 'billing_sync' THEN
    RAISE EXCEPTION 'apply_subscription needs the lease of a billing_sync job' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.billing_customers c
                  WHERE c.tenant_id = v_tenant AND c.stripe_customer_id = p_customer) THEN
    RAISE EXCEPTION 'the customer does not belong to this tenant' USING ERRCODE = '42501';
  END IF;
  IF p_fetched_at IS NULL OR p_fetched_at > v_now THEN
    RAISE EXCEPTION 'apply_subscription: the fetch time must be in the past' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.subscriptions AS s
         (tenant_id, stripe_subscription_id, plan, status, current_period_end, cancel_at, past_due_since, fetched_at)
  VALUES (v_tenant, p_subscription, p_plan, p_status, p_period_end, p_cancel_at,
          CASE WHEN p_status = 'past_due' THEN v_now END, p_fetched_at)
  ON CONFLICT (tenant_id) DO UPDATE
    SET stripe_subscription_id = EXCLUDED.stripe_subscription_id, plan = EXCLUDED.plan, status = EXCLUDED.status,
        current_period_end = EXCLUDED.current_period_end, cancel_at = EXCLUDED.cancel_at,
        -- The grace period starts once per failure, not again with every event.
        past_due_since = CASE WHEN EXCLUDED.status = 'past_due'
                              THEN CASE WHEN s.stripe_subscription_id = EXCLUDED.stripe_subscription_id
                                        THEN COALESCE(s.past_due_since, EXCLUDED.past_due_since)
                                        ELSE EXCLUDED.past_due_since END END,
        fetched_at = EXCLUDED.fetched_at
    WHERE s.fetched_at <= EXCLUDED.fetched_at;
  RETURN CASE WHEN FOUND THEN 'applied' ELSE 'stale' END;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Usage, for the limits (packages/core has the numbers)
-- ---------------------------------------------------------------------------------------------------------------

-- One lock per company: counting and then acting (finalize, invite) take turns, so parallel requests cannot pass a
-- limit together. Always taken before the range lock of app.finalize_invoice.
CREATE FUNCTION app.lock_usage() RETURNS void
  LANGUAGE sql SET search_path = ''
  AS $$ SELECT pg_catalog.pg_advisory_xact_lock(
                 pg_catalog.hashtextextended('usage:' || app.current_tenant_id()::text, 0)) $$;

-- Invoices (380) finalized in this calendar month in Germany. From the audit log: append-only, written by a trigger
-- in the transaction that takes the number. Corrections (381) do not count.
CREATE INDEX audit_log_finalized_idx ON audit_log (tenant_id, at_ms)
  WHERE action = 'invoice.finalized' AND payload ->> 'type' = '380';
CREATE FUNCTION app.finalized_this_month() RETURNS integer
  LANGUAGE sql STABLE SET search_path = ''
  AS $$
    SELECT pg_catalog.count(*)::integer FROM public.audit_log a
     WHERE a.tenant_id = app.current_tenant_id() AND a.action = 'invoice.finalized' AND a.payload ->> 'type' = '380'
       AND a.at_ms >= (pg_catalog.date_part('epoch',
             pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'Europe/Berlin') AT TIME ZONE 'Europe/Berlin')
             * 1000)::bigint
  $$;

-- Members of every role plus open invitations. An advisor whose access ran out keeps the seat until removed: extending
-- the access must not be a way around the limit. A number only: a member may see how full the company is, not who was
-- invited. `p_except_email` leaves out an open invitation that is about to be replaced or sent again.
CREATE FUNCTION app.seats_used(p_except_email text DEFAULT NULL) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT CASE WHEN app.can_read(app.current_tenant_id()) THEN (
      (SELECT pg_catalog.count(*) FROM public.memberships m
        WHERE m.tenant_id = app.current_tenant_id())
      + (SELECT pg_catalog.count(*) FROM public.invites i
          WHERE i.tenant_id = app.current_tenant_id() AND i.accepted_at IS NULL AND i.expires_at > pg_catalog.now()
            AND i.email IS DISTINCT FROM pg_catalog.lower(p_except_email)))::integer END
  $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Audit (ADR-0017): plan changes and dead syncs by trigger, the rest through two narrow functions
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.audit_subscriptions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF TG_OP = 'INSERT' OR (OLD.plan, OLD.status, OLD.cancel_at) IS DISTINCT FROM (NEW.plan, NEW.status, NEW.cancel_at) THEN
    PERFORM app.audit_append(NEW.tenant_id, 'billing.plan_changed', 'tenant', NEW.tenant_id,
      pg_catalog.jsonb_build_object(
        'plan', NEW.plan, 'status', NEW.status,
        'from', CASE WHEN TG_OP = 'UPDATE' THEN OLD.status ELSE 'none' END,
        'endsOn', COALESCE(pg_catalog.to_char(NEW.cancel_at AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD'), '')));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER subscriptions_audit AFTER INSERT OR UPDATE ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.audit_subscriptions();

-- A sync that has no attempts left: the stored state may be old, and a person must look.
CREATE FUNCTION app.audit_dead_billing_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  PERFORM app.audit_append(NEW.tenant_id, 'billing.sync_failed', 'tenant', NEW.tenant_id,
                           pg_catalog.jsonb_build_object('attempts', NEW.attempts::text));
  RETURN NULL;
END $$;
CREATE TRIGGER jobs_billing_dead_audit AFTER UPDATE OF status ON jobs
  FOR EACH ROW WHEN (NEW.type = 'billing_sync' AND NEW.status = 'dead' AND OLD.status <> 'dead')
  EXECUTE FUNCTION app.audit_dead_billing_sync();

-- What a person did or ran into. Owners start a Checkout and open the portal; writers can hit a limit.
CREATE FUNCTION app.audit_billing(p_event text, p_plan text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
BEGIN
  IF p_event IS NULL OR p_event NOT IN ('checkout_started', 'portal_opened', 'limit_invoices', 'limit_seats')
     OR p_plan IS NULL OR p_plan NOT IN ('free', 'pro') THEN
    RAISE EXCEPTION 'unknown billing event' USING ERRCODE = '22023';
  END IF;
  IF v_tenant IS NULL OR NOT app.can_write(v_tenant)
     OR (p_event IN ('checkout_started', 'portal_opened') AND NOT app.is_owner(v_tenant)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_event IN ('limit_invoices', 'limit_seats') THEN
    PERFORM app.audit_append(v_tenant, 'billing.limit_hit', 'tenant', v_tenant,
      pg_catalog.jsonb_build_object('limit', pg_catalog.substr(p_event, 7), 'plan', p_plan));
  ELSE
    PERFORM app.audit_append(v_tenant, 'billing.' || p_event, 'tenant', v_tenant,
      pg_catalog.jsonb_build_object('plan', p_plan));
  END IF;
END $$;

-- Worker, after app.reserve_ai refused: was it the company's month budget (not the cap of the whole service)? Then it
-- is a limit of the plan, logged once per document. Returns whether it was.
CREATE FUNCTION app.audit_ai_limit(p_micros bigint, p_tenant_month_cap bigint, p_plan text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_tenant   uuid := app.current_tenant_id();
  v_document uuid := app.current_job_document_id();
  v_used     bigint;
BEGIN
  IF v_tenant IS NULL OR v_document IS NULL OR NOT app.job_lease_held(v_tenant) THEN
    RAISE EXCEPTION 'audit_ai_limit needs the lease of a document job' USING ERRCODE = '42501';
  END IF;
  IF p_plan IS NULL OR p_plan NOT IN ('free', 'pro') THEN
    RAISE EXCEPTION 'unknown plan' USING ERRCODE = '22023';
  END IF;
  SELECT m.reserved_micros + m.spent_micros INTO v_used FROM public.ai_budget_month m
   WHERE m.tenant_id = v_tenant
     AND m.month = pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC')::date;
  IF COALESCE(v_used, 0) + p_micros <= p_tenant_month_cap THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.audit_log a
                  WHERE a.tenant_id = v_tenant AND a.action = 'billing.limit_hit'
                    AND a.payload ->> 'document' = v_document::text) THEN
    PERFORM app.audit_append(v_tenant, 'billing.limit_hit', 'tenant', v_tenant,
      pg_catalog.jsonb_build_object('limit', 'ai', 'plan', p_plan, 'document', v_document::text));
  END IF;
  RETURN true;
END $$;
CREATE INDEX audit_log_ai_limit_idx ON audit_log (tenant_id, (payload ->> 'document'))
  WHERE action = 'billing.limit_hit';

REVOKE ALL ON FUNCTION app.link_stripe_customer(text), app.receive_stripe_event(text, text, text, timestamptz),
                       app.apply_subscription(text, text, text, text, timestamptz, timestamptz, timestamptz),
                       app.lock_usage(), app.finalized_this_month(), app.seats_used(text), app.audit_subscriptions(),
                       app.audit_dead_billing_sync(), app.audit_billing(text, text),
                       app.audit_ai_limit(bigint, bigint, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.link_stripe_customer(text), app.receive_stripe_event(text, text, text, timestamptz),
                          app.lock_usage(), app.finalized_this_month(), app.seats_used(text),
                          app.audit_billing(text, text)
  TO durchschlag_app;
GRANT EXECUTE ON FUNCTION app.apply_subscription(text, text, text, text, timestamptz, timestamptz, timestamptz),
                          app.audit_ai_limit(bigint, bigint, text)
  TO durchschlag_worker;
