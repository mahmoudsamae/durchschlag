-- 0004: documents and the job queue. Runs as durchschlag_migrator. See ADR-0012 (and ADR-0003, ADR-0008).
-- Adds the third role, durchschlag_worker. It is created by `bootstrap`, like the other two.

-- ---------------------------------------------------------------------------------------------------------------
-- documents: one row per distinct file of a tenant. Content addressed: the same bytes uploaded twice are the
-- same document (UNIQUE (tenant_id, sha256)). Immutable: nobody at runtime may update or delete a row.
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE documents (
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  mime         text NOT NULL CHECK (mime ~ '^[a-z0-9][a-z0-9.+-]{0,126}/[a-z0-9][a-z0-9.+-]{0,126}$'),
  size_bytes   bigint NOT NULL CHECK (size_bytes > 0),
  -- Safe display name: shown to people, never used as a path. No separators, no control characters.
  display_name text NOT NULL CHECK (
                 length(display_name) BETWEEN 1 AND 255 AND btrim(display_name) <> ''
                 AND display_name !~ '[[:cntrl:]/\\]'),
  -- Where the bytes live. Always below the tenant's own prefix (docs/security.md, T2), never absolute, never `..`.
  storage_key  text NOT NULL CHECK (
                 length(storage_key) BETWEEN 1 AND 500
                 AND starts_with(storage_key, tenant_id::text || '/')
                 AND storage_key !~ '[[:cntrl:]\\]'
                 AND storage_key !~ '(^|/)\.\.?(/|$)'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sha256)
);

-- ---------------------------------------------------------------------------------------------------------------
-- jobs: the queue (ADR-0003). One row per job; `failed` = a retry is scheduled, `dead` = no attempts left.
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE jobs (
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  -- Exactly JOB_TYPES and JOB_STATUSES of packages/core (a test compares both lists).
  type         text NOT NULL CHECK (type IN ('noop')),
  dedupe_key   text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  -- Ids only (JobPayloadSchema in packages/core): never file content, file names or personal data.
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
                 jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 1024),
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'dead')),
  -- Counts claims. It is also the fencing token: a worker may only touch the job while `attempts` is the value it
  -- was given at claim time.
  attempts     integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  run_after    timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  locked_by    text CHECK (length(locked_by) BETWEEN 1 AND 100),
  -- Short code of the last failure, never a message (messages can quote invoice content).
  last_error   text CHECK (length(last_error) <= 200),
  -- W3C trace id (32 hex characters); follows the invoice from upload to archive (docs/architecture.md).
  trace_id     text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '') CHECK (trace_id ~ '^[0-9a-f]{32}$'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (id),
  UNIQUE (tenant_id, type, dedupe_key),
  CONSTRAINT jobs_attempts_within_max CHECK (attempts <= max_attempts),
  CONSTRAINT jobs_lock_with_running CHECK ((status = 'running') = (locked_by IS NOT NULL)),
  CONSTRAINT jobs_lock_complete CHECK ((locked_by IS NULL) = (locked_until IS NULL))
);

CREATE INDEX jobs_ready_idx   ON jobs (run_after)    WHERE status IN ('queued', 'failed');
CREATE INDEX jobs_expired_idx ON jobs (locked_until) WHERE status = 'running';
CREATE INDEX jobs_tenant_status_idx ON jobs (tenant_id, status);

CREATE TRIGGER jobs_touch BEFORE UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- ---------------------------------------------------------------------------------------------------------------
-- Row level security: enabled and forced, like every table.
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
ALTER TABLE jobs      ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs      FORCE ROW LEVEL SECURITY;

-- App role: read for every role of the tenant, insert for owners and members. No UPDATE, no DELETE.
CREATE POLICY documents_select ON documents FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY documents_insert ON documents FOR INSERT TO durchschlag_app
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));

CREATE POLICY jobs_select ON jobs FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.can_read(tenant_id));
CREATE POLICY jobs_insert ON jobs FOR INSERT TO durchschlag_app
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.can_write(tenant_id));

-- ---------------------------------------------------------------------------------------------------------------
-- Worker context. The worker has no user and no membership. Its access to a tenant is bound to a job lease it
-- actually holds: the transaction states (job, worker, attempt) and the tenant, and every policy asks the
-- database whether that job is running, locked by that worker, at that attempt, for that tenant.
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION app.current_job_id() RETURNS uuid
  LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT NULLIF(pg_catalog.current_setting('app.job_id', true), '')::uuid $$;

CREATE FUNCTION app.current_worker_id() RETURNS text
  LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT NULLIF(pg_catalog.current_setting('app.worker_id', true), '') $$;

CREATE FUNCTION app.current_attempt() RETURNS integer
  LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT NULLIF(pg_catalog.current_setting('app.attempt', true), '')::integer $$;

-- True only while the current job lease is held by the current worker, for exactly the current tenant.
-- SECURITY DEFINER: the worker role has no privilege on the lock columns and policies must not recurse.
CREATE FUNCTION app.job_lease_held(p_tenant uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
    SELECT COALESCE(p_tenant = app.current_tenant_id() AND EXISTS (
      SELECT 1 FROM public.jobs j
       WHERE j.id = app.current_job_id()
         AND j.tenant_id = p_tenant
         AND j.status = 'running'
         AND j.locked_by = app.current_worker_id()
         AND j.attempts = app.current_attempt()
         AND j.locked_until > pg_catalog.now()), false)
  $$;

-- Worker role: only the job it holds and the documents of that job's tenant. Read only.
CREATE POLICY documents_worker_select ON documents FOR SELECT TO durchschlag_worker
  USING (app.job_lease_held(tenant_id));
CREATE POLICY jobs_worker_select ON jobs FOR SELECT TO durchschlag_worker
  USING (id = app.current_job_id() AND app.job_lease_held(tenant_id));

-- ---------------------------------------------------------------------------------------------------------------
-- Queue functions. SECURITY DEFINER (owned by the migrator, which bypasses RLS): they work across tenants, but
-- they return and change only what the queue needs. Claiming never exposes payloads or documents.
-- ---------------------------------------------------------------------------------------------------------------

-- Claims up to p_limit jobs for p_lease_seconds. A job is claimable when it is queued or failed and due, or when
-- it is running and its lease has expired (its worker died). An expired job that has used all its attempts is not
-- run again: it becomes dead (a job that keeps killing its worker must not loop forever).
CREATE FUNCTION app.claim_jobs(p_worker text, p_limit integer, p_lease_seconds integer)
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
     ORDER BY j.run_after, j.created_at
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

-- Extends the lease. False when the caller no longer holds the job (fencing: job, worker and attempt must match).
CREATE FUNCTION app.renew_lease(p_job uuid, p_worker text, p_attempt integer, p_lease_seconds integer)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 1 AND 3600 THEN
    RAISE EXCEPTION 'renew_lease: lease must be between 1 and 3600 seconds' USING ERRCODE = '22023';
  END IF;
  UPDATE public.jobs j
     SET locked_until = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds)
   WHERE j.id = p_job AND j.status = 'running' AND j.locked_by = p_worker AND j.attempts = p_attempt;
  RETURN FOUND;
END $$;

-- Marks the job done. False when the caller no longer holds it (another worker took over, or it was released).
-- An expired lease that nobody has taken over yet may still complete: the fence is the attempt, not the clock.
CREATE FUNCTION app.complete_job(p_job uuid, p_worker text, p_attempt integer)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  UPDATE public.jobs j
     SET status = 'done', locked_by = NULL, locked_until = NULL, last_error = NULL
   WHERE j.id = p_job AND j.status = 'running' AND j.locked_by = p_worker AND j.attempts = p_attempt;
  RETURN FOUND;
END $$;

-- Records a failed attempt. Returns the new status ('failed' with a retry scheduled, or 'dead'), or NULL when the
-- caller no longer holds the job. Delay: exponential with equal jitter, min(base * 2^(attempt-1), 1 hour) * [0.5, 1).
-- Equal jitter keeps every delay at least as long as the one before it (until the cap). p_retryable = false (for
-- example: no handler for this type) goes straight to dead. The error is cut to a short single line.
CREATE FUNCTION app.fail_job(p_job uuid, p_worker text, p_attempt integer, p_error text,
                             p_retryable boolean DEFAULT true, p_base_seconds double precision DEFAULT 5)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_status text;
BEGIN
  IF p_base_seconds IS NULL OR p_base_seconds < 0 OR p_base_seconds > 3600 THEN
    RAISE EXCEPTION 'fail_job: base delay must be between 0 and 3600 seconds' USING ERRCODE = '22023';
  END IF;
  UPDATE public.jobs j
     SET status = CASE WHEN p_retryable AND j.attempts < j.max_attempts THEN 'failed' ELSE 'dead' END,
         run_after = CASE WHEN p_retryable AND j.attempts < j.max_attempts
                          THEN pg_catalog.now() + pg_catalog.make_interval(secs =>
                                 LEAST(p_base_seconds * pg_catalog.power(2, j.attempts - 1), 3600)
                                 * (0.5 + pg_catalog.random() * 0.5))
                          ELSE j.run_after END,
         locked_by = NULL, locked_until = NULL,
         last_error = pg_catalog.left(pg_catalog.regexp_replace(COALESCE(p_error, 'error'), '[[:cntrl:]]+', ' ', 'g'), 200)
   WHERE j.id = p_job AND j.status = 'running' AND j.locked_by = p_worker AND j.attempts = p_attempt
  RETURNING j.status INTO v_status;
  RETURN v_status;
END $$;

-- Gives a job back without counting a failure (graceful shutdown): queued and due at once. `attempts` is kept, so
-- the attempt number stays a valid fencing token and never repeats.
CREATE FUNCTION app.release_job(p_job uuid, p_worker text, p_attempt integer)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  UPDATE public.jobs j
     SET status = 'queued', run_after = pg_catalog.now(), locked_by = NULL, locked_until = NULL
   WHERE j.id = p_job AND j.status = 'running' AND j.locked_by = p_worker AND j.attempts = p_attempt;
  RETURN FOUND;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Privileges. New functions are executable by PUBLIC by default: revoke first, then grant by role.
-- ---------------------------------------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION app.current_job_id(), app.current_worker_id(), app.current_attempt(),
                       app.job_lease_held(uuid), app.claim_jobs(text, integer, integer),
                       app.renew_lease(uuid, text, integer, integer), app.complete_job(uuid, text, integer),
                       app.fail_job(uuid, text, integer, text, boolean, double precision),
                       app.release_job(uuid, text, integer)
  FROM PUBLIC;

GRANT USAGE ON SCHEMA app TO durchschlag_worker;
GRANT USAGE ON SCHEMA public TO durchschlag_worker;
-- The worker can run the queue functions and the policy helpers, nothing else in the app schema.
GRANT EXECUTE ON FUNCTION app.current_tenant_id(), app.current_job_id(), app.current_worker_id(),
                          app.current_attempt(), app.job_lease_held(uuid),
                          app.claim_jobs(text, integer, integer), app.renew_lease(uuid, text, integer, integer),
                          app.complete_job(uuid, text, integer),
                          app.fail_job(uuid, text, integer, text, boolean, double precision),
                          app.release_job(uuid, text, integer)
  TO durchschlag_worker;

-- App role: sees and inserts documents and jobs; cannot change them, and cannot call any queue function.
GRANT SELECT ON documents, jobs TO durchschlag_app;
GRANT INSERT (tenant_id, id, sha256, mime, size_bytes, display_name, storage_key) ON documents TO durchschlag_app;
GRANT INSERT (tenant_id, id, type, dedupe_key, payload, max_attempts, trace_id) ON jobs TO durchschlag_app;

-- Worker role: read the payload of the job it holds and the documents of its tenant. Columns, not tables: it
-- cannot read lock state or errors of other columns, and it cannot write anything except through the functions.
GRANT SELECT ON documents TO durchschlag_worker;
GRANT SELECT (tenant_id, id, type, dedupe_key, payload, attempts, trace_id) ON jobs TO durchschlag_worker;
