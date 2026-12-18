-- 0007: AI tiers (ADR-0015). Runs as durchschlag_migrator.
--
-- 1. extractions.tier learns the two model tiers.
-- 2. ai_calls: append-only record of every model call (what, how much, what it cost, how it ended). No document text, no
--    prompt, no raw answer: only the validated result of an accepted call (needed to reuse it after a crash).
-- 3. Budgets: ai_budget_day (global, per UTC day), ai_budget_month (per tenant and UTC month), ai_reservations.
--    Nobody at runtime writes them directly. app.reserve_ai() and app.settle_ai() do, bound to a held job lease.
--
-- All amounts are micro-euros (integers). Money is never a float (AGENTS.md rule 6).

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Tiers: exactly EXTRACTION_TIERS of packages/core.
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE extractions DROP CONSTRAINT extractions_tier_check;
ALTER TABLE extractions ADD CONSTRAINT extractions_tier_check
  CHECK (tier IN ('cache', 'template', 'rules', 'manual', 'ai_small', 'ai_large'));

-- ---------------------------------------------------------------------------------------------------------------
-- 2. ai_calls (append-only, like extractions)
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE ai_calls (
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  document_id       uuid NOT NULL,
  tier              text NOT NULL CHECK (tier IN ('ai_small', 'ai_large')),
  provider          text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_-]{0,29}$'),
  model             text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  prompt_version    text NOT NULL CHECK (prompt_version ~ '^[a-z][a-z0-9-]{0,40}$'),
  prompt_hash       text NOT NULL CHECK (prompt_hash ~ '^[0-9a-f]{64}$'),
  input_hash        text NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
  -- IBANs, BICs and card numbers replaced before sending: a count, never a value.
  redactions        integer NOT NULL CHECK (redactions >= 0),
  input_tokens       integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens      integer NOT NULL CHECK (output_tokens >= 0),
  cache_write_tokens integer NOT NULL CHECK (cache_write_tokens >= 0),
  cache_read_tokens  integer NOT NULL CHECK (cache_read_tokens >= 0),
  cost_micros       bigint NOT NULL CHECK (cost_micros >= 0),
  latency_ms        integer NOT NULL CHECK (latency_ms >= 0),
  outcome           text NOT NULL CHECK (outcome IN ('accepted', 'rejected', 'failed')),
  -- A rejection code (invalid_json, schema, too_many_lines, checks_failed) or a provider failure code.
  code              text CHECK (code ~ '^[a-z][a-z0-9_]{0,29}$'),
  -- ExtractionResult of packages/core, validated in code before every write and read. Only for an accepted call.
  result            jsonb CHECK (result IS NULL OR (jsonb_typeof(result) = 'object' AND octet_length(result::text) <= 262144)),
  -- Written by a recorded provider: hand-made, tests the pipeline, not a model.
  synthetic         boolean NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id),
  CHECK ((outcome = 'accepted') = (result IS NOT NULL)),
  CHECK ((outcome = 'accepted') = (code IS NULL))
);

CREATE INDEX ai_calls_reuse_idx ON ai_calls (tenant_id, document_id, input_hash, model, prompt_hash, created_at DESC);

CREATE FUNCTION app.ai_calls_append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
  BEGIN
    RAISE EXCEPTION 'ai_calls are append-only' USING ERRCODE = '42501';
  END
  $$;
CREATE TRIGGER ai_calls_append_only BEFORE UPDATE ON ai_calls
  FOR EACH ROW EXECUTE FUNCTION app.ai_calls_append_only();

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Budgets
-- ---------------------------------------------------------------------------------------------------------------

-- Global, per UTC day. No tenant column: it is the cap of the whole service (AI_DAILY_BUDGET_EUR).
CREATE TABLE ai_budget_day (
  day             date PRIMARY KEY,
  reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  spent_micros    bigint NOT NULL DEFAULT 0 CHECK (spent_micros >= 0)
);

-- Per tenant and UTC month.
CREATE TABLE ai_budget_month (
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  month           date NOT NULL CHECK (pg_catalog.date_part('day', month) = 1),
  reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  spent_micros    bigint NOT NULL DEFAULT 0 CHECK (spent_micros >= 0),
  PRIMARY KEY (tenant_id, month)
);

-- An amount set aside BEFORE a call, until the real cost is known. `open` becomes `settled` exactly once.
CREATE TABLE ai_reservations (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  day        date NOT NULL,
  month      date NOT NULL,
  micros     bigint NOT NULL CHECK (micros > 0),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- ---------------------------------------------------------------------------------------------------------------
-- Row level security: enabled and forced, like every table. The two budget tables and the reservations have no policy
-- for the runtime roles at all (the app role may read its tenant's month), so only the definer functions below reach them.
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE ai_calls        ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_calls        FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_day   ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_day   FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_month ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_month FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_reservations FORCE ROW LEVEL SECURITY;

CREATE POLICY ai_calls_select ON ai_calls FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY ai_budget_month_select ON ai_budget_month FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));

-- Worker: reads and appends the calls of exactly the document named in the job it holds (ADR-0012).
CREATE POLICY ai_calls_worker_select ON ai_calls FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id) AND document_id = app.current_job_document_id());
CREATE POLICY ai_calls_worker_insert ON ai_calls FOR INSERT TO durchschlag_worker
  WITH CHECK (app.job_lease_held(tenant_id) AND document_id = app.current_job_document_id());

GRANT SELECT ON ai_calls, ai_budget_month TO durchschlag_app;
GRANT SELECT ON ai_calls TO durchschlag_worker;
GRANT INSERT (tenant_id, document_id, tier, provider, model, prompt_version, prompt_hash, input_hash, redactions,
              input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, cost_micros, latency_ms,
              outcome, code, result, synthetic) ON ai_calls TO durchschlag_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- app.reserve_ai(): set aside p_micros against the global day cap and the tenant's month cap, or refuse.
--
-- Atomic without a check-then-act race: each cap is one conditional UPDATE (`... WHERE reserved + spent + p <= cap`).
-- A concurrent caller waits for the row lock, then PostgreSQL re-evaluates the WHERE on the new row version, so many
-- concurrent reservations can never exceed a cap. The two rows are always taken in the same order (day, then month), so
-- there is no deadlock. If the month cap refuses, the day reservation is undone in the same transaction.
-- Returns the reservation id, or NULL when a cap would be exceeded. Needs a held job lease.
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.reserve_ai(p_micros bigint, p_tenant_month_cap bigint, p_global_day_cap bigint) RETURNS uuid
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
-- app.settle_ai(): the call is over; the reservation becomes the real cost. Exactly once: a second call (a retried job)
-- returns false and changes nothing. A real cost above the reservation is recorded as it is (the estimate is an upper
-- bound, so this is a safety net, not a plan).
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.settle_ai(p_reservation uuid, p_actual_micros bigint) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
  DECLARE
    v_tenant uuid := app.current_tenant_id();
    v_res    public.ai_reservations%ROWTYPE;
  BEGIN
    IF v_tenant IS NULL OR NOT app.job_lease_held(v_tenant) THEN
      RAISE EXCEPTION 'settle_ai needs a held job lease' USING ERRCODE = '42501';
    END IF;
    IF p_actual_micros IS NULL OR p_actual_micros < 0 THEN
      RAISE EXCEPTION 'settle_ai: cost must not be negative' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_res FROM public.ai_reservations
     WHERE tenant_id = v_tenant AND id = p_reservation AND status = 'open'
       FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;

    UPDATE public.ai_budget_day
       SET reserved_micros = reserved_micros - v_res.micros, spent_micros = spent_micros + p_actual_micros
     WHERE day = v_res.day;
    UPDATE public.ai_budget_month
       SET reserved_micros = reserved_micros - v_res.micros, spent_micros = spent_micros + p_actual_micros
     WHERE tenant_id = v_tenant AND month = v_res.month;
    UPDATE public.ai_reservations SET status = 'settled' WHERE tenant_id = v_tenant AND id = p_reservation;
    RETURN true;
  END
  $$;

REVOKE ALL ON FUNCTION app.reserve_ai(bigint, bigint, bigint), app.settle_ai(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reserve_ai(bigint, bigint, bigint), app.settle_ai(uuid, bigint) TO durchschlag_worker;
