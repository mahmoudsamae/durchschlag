-- 0022: guided tour, onboarding checklist, trace ids and operator figures (ADR-0022). Runs as durchschlag_migrator.

-- ---------------------------------------------------------------------------------------------------------------
-- Guided tour: "seen" belongs to the person, not to the browser and not to a company
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE users ADD COLUMN tour_done_at timestamptz;
-- People who already work with Durchschlag are not greeted with a tour. They can start it from the help menu.
UPDATE users SET tour_done_at = now();

-- No runtime role has a privilege on `users`; both functions answer for the user of the transaction only.
CREATE FUNCTION app.tour_done() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT COALESCE((SELECT u.tour_done_at IS NOT NULL FROM public.users u WHERE u.id = app.current_user_id()), true)
  $$;

CREATE FUNCTION app.finish_tour() RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = ''
  AS $$
    UPDATE public.users SET tour_done_at = pg_catalog.now()
     WHERE id = app.current_user_id() AND tour_done_at IS NULL
  $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Onboarding checklist: the two things no other table knows
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE onboarding_marks (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- numbers_confirmed: an owner looked at the number ranges and left them as they are; counts for the company.
  -- dismissed: this person does not want to see the checklist of this company; counts for them only.
  kind       text NOT NULL CHECK (kind IN ('numbers_confirmed', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, kind)
);
ALTER TABLE onboarding_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding_marks FORCE ROW LEVEL SECURITY;
CREATE POLICY onboarding_marks_select ON onboarding_marks FOR SELECT TO durchschlag_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.can_read(app.current_tenant_id())));
CREATE POLICY onboarding_marks_insert ON onboarding_marks FOR INSERT TO durchschlag_app
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND user_id = (SELECT app.current_user_id())
              AND (SELECT app.can_read(app.current_tenant_id()))
              AND (kind = 'dismissed' OR (SELECT app.is_owner(app.current_tenant_id()))));
GRANT SELECT ON onboarding_marks TO durchschlag_app;
GRANT INSERT (tenant_id, user_id, kind) ON onboarding_marks TO durchschlag_app;

-- ---------------------------------------------------------------------------------------------------------------
-- Trace ids: a job made by a request carries the id of that request
-- ---------------------------------------------------------------------------------------------------------------

-- The transaction setting if it is a trace id, else a new one: a wrong setting must never stop an insert.
CREATE FUNCTION app.new_trace_id() RETURNS text
  LANGUAGE sql VOLATILE SET search_path = ''
  AS $$
    SELECT CASE WHEN pg_catalog.current_setting('app.trace_id', true) ~ '^[0-9a-f]{32}$'
                THEN pg_catalog.current_setting('app.trace_id', true)
                ELSE pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') END
  $$;
ALTER TABLE jobs ALTER COLUMN trace_id SET DEFAULT app.new_trace_id();

-- ---------------------------------------------------------------------------------------------------------------
-- How long jobs take. Rows from before this migration have no times and are not counted: nothing is made up.
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE jobs ADD COLUMN started_at timestamptz, ADD COLUMN finished_at timestamptz;

-- The last attempt: a new claim starts the clock again, giving a job back stops counting.
CREATE FUNCTION app.jobs_times() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF NEW.status = 'running' AND (OLD.status <> 'running' OR NEW.attempts <> OLD.attempts) THEN
    NEW.started_at := pg_catalog.now();
    NEW.finished_at := NULL;
  ELSIF OLD.status = 'running' AND NEW.status IN ('done', 'failed', 'dead') THEN
    NEW.finished_at := pg_catalog.now();
  ELSIF OLD.status = 'running' AND NEW.status = 'queued' THEN
    NEW.started_at := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER jobs_times BEFORE UPDATE OF status, attempts ON jobs
  FOR EACH ROW EXECUTE FUNCTION app.jobs_times();
CREATE INDEX jobs_finished_idx ON jobs (finished_at) WHERE status = 'done';

-- ---------------------------------------------------------------------------------------------------------------
-- Figures of the installation, across companies: counts, codes and durations only. No id, no name, no payload.
-- The web app may ask; the page that shows them is open to the operator only (OPERATOR_EMAILS, ADR-0022).
-- ---------------------------------------------------------------------------------------------------------------

CREATE SCHEMA ops;

-- For the health check. `waiting`: due or scheduled. The age counts from the moment a job could have run: a job that
-- waits for its retry is not late, one whose worker died is.
CREATE FUNCTION ops.queue_health() RETURNS TABLE (waiting integer, oldest_seconds integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT (SELECT pg_catalog.count(*)::integer FROM public.jobs j WHERE j.status IN ('queued', 'failed')),
           COALESCE(pg_catalog.floor(EXTRACT(EPOCH FROM pg_catalog.now() - LEAST(
             (SELECT pg_catalog.min(j.run_after) FROM public.jobs j
               WHERE j.status IN ('queued', 'failed') AND j.run_after <= pg_catalog.now()),
             (SELECT pg_catalog.min(j.locked_until) FROM public.jobs j
               WHERE j.status = 'running' AND j.locked_until <= pg_catalog.now()))))::integer, 0)
  $$;

CREATE FUNCTION ops.job_counts() RETURNS TABLE (type text, status text, jobs integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT j.type, j.status, pg_catalog.count(*)::integer FROM public.jobs j GROUP BY j.type, j.status ORDER BY 1, 2
  $$;

-- Jobs that wait for a retry (failed) or gave up (dead), by error code.
CREATE FUNCTION ops.job_failures() RETURNS TABLE (type text, status text, code text, jobs integer, last_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT j.type, j.status, COALESCE(j.last_error, 'unknown'), pg_catalog.count(*)::integer, pg_catalog.max(j.updated_at)
      FROM public.jobs j WHERE j.status IN ('failed', 'dead')
     GROUP BY 1, 2, 3 ORDER BY 5 DESC LIMIT 50
  $$;

CREATE FUNCTION ops.job_durations(p_hours integer)
  RETURNS TABLE (type text, jobs integer, p50_ms integer, p95_ms integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT j.type, pg_catalog.count(*)::integer,
           pg_catalog.round(pg_catalog.percentile_cont(0.5) WITHIN GROUP (ORDER BY t.ms))::integer,
           pg_catalog.round(pg_catalog.percentile_cont(0.95) WITHIN GROUP (ORDER BY t.ms))::integer
      FROM public.jobs j
     CROSS JOIN LATERAL (SELECT (EXTRACT(EPOCH FROM j.finished_at - j.started_at) * 1000)::double precision AS ms) t
     WHERE j.status = 'done' AND j.started_at IS NOT NULL
       AND j.finished_at > pg_catalog.now() - pg_catalog.make_interval(hours => p_hours)
     GROUP BY j.type ORDER BY 1
  $$;

-- AI cost of the UTC day (the day of the budget) and the number of demo sandboxes.
CREATE FUNCTION ops.totals() RETURNS TABLE (ai_spent_micros bigint, ai_reserved_micros bigint, live_sandboxes integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT COALESCE((SELECT b.spent_micros FROM public.ai_budget_day b
                      WHERE b.day = (pg_catalog.now() AT TIME ZONE 'UTC')::date), 0),
           COALESCE((SELECT b.reserved_micros FROM public.ai_budget_day b
                      WHERE b.day = (pg_catalog.now() AT TIME ZONE 'UTC')::date), 0),
           (SELECT c.live FROM public.demo_capacity c)
  $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------------------------

REVOKE ALL ON SCHEMA ops FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tour_done(), app.finish_tour(), app.new_trace_id(), app.jobs_times(),
                       ops.queue_health(), ops.job_counts(), ops.job_failures(), ops.job_durations(integer), ops.totals()
  FROM PUBLIC;
GRANT USAGE ON SCHEMA ops TO durchschlag_app;
GRANT EXECUTE ON FUNCTION app.tour_done(), app.finish_tour(), app.new_trace_id(),
                          ops.queue_health(), ops.job_counts(), ops.job_failures(), ops.job_durations(integer), ops.totals()
  TO durchschlag_app;
