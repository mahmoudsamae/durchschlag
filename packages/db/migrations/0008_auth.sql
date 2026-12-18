-- 0008: accounts, sign-in tokens, sessions, rate limits, mail outbox, invites. See ADR-0016.
-- Runs as durchschlag_migrator. The tables here belong to no tenant; the runtime roles get NO privilege on the
-- global ones (users, login_tokens, sessions, rate_limits, email_outbox). They reach them only through the SECURITY
-- DEFINER functions of the schema `auth` below, each of which does one narrow thing. Every function has an empty
-- search_path and schema-qualified tables; built-ins resolve through the implicit pg_catalog.

CREATE SCHEMA auth;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO durchschlag_app, durchschlag_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Always stored lower case; the unique index makes the address the identity.
  email           text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  last_tenant_id  uuid REFERENCES tenants (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_sign_in_at timestamptz
);

-- Only the sha256 of the token is stored. One live token per outbox row: a retry replaces it.
CREATE TABLE login_tokens (
  token_hash  bytea PRIMARY KEY CHECK (length(token_hash) = 32),
  outbox_id   uuid NOT NULL UNIQUE,
  email       text NOT NULL CHECK (email = lower(email)),
  -- Where to go after sign-in (step-up). A path of our own, no query, no host: checked here and in code.
  next_path   text CHECK (next_path ~ '^/([A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*)?$'),
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Only the sha256 of the session id is stored (OWASP Session Management: the id is a bearer secret).
CREATE TABLE sessions (
  id_hash          bytea PRIMARY KEY CHECK (length(id_hash) = 32),
  user_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  tenant_id        uuid REFERENCES tenants (id) ON DELETE CASCADE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  -- Absolute lifetime. Never extended, not even by a rotation.
  expires_at       timestamptz NOT NULL,
  -- When the user last proved control of the mailbox. Step-up actions need this to be recent.
  authenticated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_tenant_user_idx ON sessions (tenant_id, user_id);

-- Fixed windows. The bucket is a keyed hash (HMAC) of the email or the IP, never the plain value.
CREATE TABLE rate_limits (
  bucket       text NOT NULL CHECK (length(bucket) BETWEEN 1 AND 200),
  window_start timestamptz NOT NULL,
  hits         integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);

-- Pending invitations. The token hash is filled by the worker when it sends the mail (see auth.issue_invite_token),
-- so no raw token ever passes through the web process after creation.
CREATE TABLE invites (
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  email              text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  role               text NOT NULL CHECK (role IN ('owner', 'member', 'advisor')),
  advisor_expires_at timestamptz,
  token_hash         bytea UNIQUE CHECK (length(token_hash) = 32),
  invited_by         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at         timestamptz NOT NULL,
  accepted_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT invites_advisor_expiry CHECK ((role = 'advisor') = (advisor_expires_at IS NOT NULL))
);
-- One open invitation per address and tenant.
CREATE UNIQUE INDEX invites_open_email_idx ON invites (tenant_id, email) WHERE accepted_at IS NULL;

-- Mail to send, written in the same transaction as the request that causes it. The worker sends it out of band, so
-- the answer to a sign-in request cannot depend on whether the address has an account (no enumeration).
CREATE TABLE email_outbox (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text NOT NULL CHECK (kind IN ('login', 'invite')),
  email            text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  next_path        text CHECK (next_path ~ '^/([A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*)?$'),
  invite_tenant_id uuid,
  invite_id        uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  locked_by        text,
  locked_until     timestamptz,
  sent_at          timestamptz,
  last_error       text,
  FOREIGN KEY (invite_tenant_id, invite_id) REFERENCES invites (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT email_outbox_invite_ref CHECK ((kind = 'invite') = (invite_id IS NOT NULL))
);
CREATE INDEX email_outbox_due_idx ON email_outbox (next_attempt_at) WHERE sent_at IS NULL;

-- memberships.user_id now points at a user. NOT VALID: rows that exist from before accounts (the demo membership of
-- a development database) are not checked; new and changed rows are. Validated right away when nothing is orphaned
-- (every fresh database), and by `seed-demo` otherwise.
ALTER TABLE memberships ADD CONSTRAINT memberships_user_fk
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE NOT VALID;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.memberships m WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = m.user_id)) THEN
    ALTER TABLE public.memberships VALIDATE CONSTRAINT memberships_user_fk;
  END IF;
END $$;

-- RLS enabled and forced everywhere. users, login_tokens, sessions, rate_limits and email_outbox get no policy and
-- no grant: unreachable for the runtime roles except through the functions below (owner = migrator, BYPASSRLS).
ALTER TABLE users        ENABLE ROW LEVEL SECURITY;
ALTER TABLE users        FORCE ROW LEVEL SECURITY;
ALTER TABLE login_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_tokens FORCE ROW LEVEL SECURITY;
ALTER TABLE sessions     ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions     FORCE ROW LEVEL SECURITY;
ALTER TABLE rate_limits  ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits  FORCE ROW LEVEL SECURITY;
ALTER TABLE email_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_outbox FORCE ROW LEVEL SECURITY;
ALTER TABLE invites      ENABLE ROW LEVEL SECURITY;
ALTER TABLE invites      FORCE ROW LEVEL SECURITY;

-- Owners see and withdraw their tenant's invitations. Creating and accepting go through functions.
CREATE POLICY invites_select ON invites FOR SELECT TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.is_owner(tenant_id));
CREATE POLICY invites_delete ON invites FOR DELETE TO durchschlag_app
  USING (tenant_id = app.current_tenant_id() AND app.is_owner(tenant_id));
GRANT SELECT (tenant_id, id, email, role, advisor_expires_at, invited_by, expires_at, accepted_at, created_at)
  ON invites TO durchschlag_app;
GRANT DELETE ON invites TO durchschlag_app;

-- ---------------------------------------------------------------------------------------------------------------
-- Rate limiting (internal; reached through auth.request_login)
-- ---------------------------------------------------------------------------------------------------------------

-- Counts a hit in the current fixed window and says whether the bucket is still within its maximum. The count is
-- always incremented, so a refused caller cannot probe the limit for free. One atomic statement.
CREATE FUNCTION auth.hit(p_bucket text, p_max integer, p_window_seconds integer) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_start timestamptz := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);
  v_hits  integer;
BEGIN
  INSERT INTO public.rate_limits AS r (bucket, window_start, hits) VALUES (p_bucket, v_start, 1)
  ON CONFLICT (bucket, window_start) DO UPDATE SET hits = r.hits + 1
  RETURNING r.hits INTO v_hits;
  RETURN v_hits <= p_max;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Sign-in
-- ---------------------------------------------------------------------------------------------------------------

-- The ONE database interaction of POST /login, whatever the address. Counts both buckets (always both), and when
-- neither is exceeded queues one mail. It never looks at `users`, so it cannot tell a known address from an unknown
-- one, and the caller cannot either. Returns 'queued', 'email_limited' or 'ip_limited'.
CREATE FUNCTION auth.request_login(p_email text, p_next text, p_email_bucket text, p_ip_bucket text,
                                   p_email_max integer, p_ip_max integer, p_window_seconds integer)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  v_ip_ok    boolean := auth.hit(p_ip_bucket, p_ip_max, p_window_seconds);
  v_email_ok boolean := auth.hit(p_email_bucket, p_email_max, p_window_seconds);
BEGIN
  IF NOT v_ip_ok THEN RETURN 'ip_limited'; END IF;
  IF NOT v_email_ok THEN RETURN 'email_limited'; END IF;
  INSERT INTO public.email_outbox (kind, email, next_path) VALUES ('login', lower(p_email), p_next);
  RETURN 'queued';
END $$;

-- The worker claims due mail. Lease and attempts as for jobs (ADR-0012), simpler: at-least-once, a duplicate mail is
-- harmless because every send issues a new token that replaces the old one.
CREATE FUNCTION auth.claim_emails(p_worker text, p_limit integer, p_lease_seconds integer)
  RETURNS TABLE (id uuid, kind text, email text, next_path text, invite_tenant_id uuid, invite_id uuid, attempt integer)
  LANGUAGE sql SECURITY DEFINER SET search_path = ''
  AS $$
  UPDATE public.email_outbox o
     SET attempts = o.attempts + 1, locked_by = p_worker,
         locked_until = now() + make_interval(secs => p_lease_seconds)
   WHERE o.id IN (SELECT q.id FROM public.email_outbox q
                   WHERE q.sent_at IS NULL AND q.attempts < 8 AND q.next_attempt_at <= now()
                     AND (q.locked_until IS NULL OR q.locked_until < now())
                   ORDER BY q.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
  RETURNING o.id, o.kind, o.email, o.next_path, o.invite_tenant_id, o.invite_id, o.attempts
  $$;

-- Stores the hash of the token the worker is about to mail (login). Only for a login row the worker holds.
CREATE FUNCTION auth.issue_login_token(p_outbox uuid, p_worker text, p_hash bytea, p_ttl_seconds integer) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_email text; v_next text;
BEGIN
  SELECT o.email, o.next_path INTO v_email, v_next FROM public.email_outbox o
   WHERE o.id = p_outbox AND o.kind = 'login' AND o.sent_at IS NULL AND o.locked_by = p_worker AND o.locked_until > now();
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.login_tokens (token_hash, outbox_id, email, next_path, expires_at)
  VALUES (p_hash, p_outbox, v_email, v_next, now() + make_interval(secs => p_ttl_seconds))
  ON CONFLICT (outbox_id) DO UPDATE
    SET token_hash = excluded.token_hash, expires_at = excluded.expires_at, consumed_at = NULL, created_at = now();
  RETURN true;
END $$;

-- Same for an invitation: the hash goes onto the invite; an earlier link of the same invite stops working.
CREATE FUNCTION auth.issue_invite_token(p_outbox uuid, p_worker text, p_hash bytea) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  UPDATE public.invites i SET token_hash = p_hash
   FROM public.email_outbox o
   WHERE o.id = p_outbox AND o.kind = 'invite' AND o.sent_at IS NULL AND o.locked_by = p_worker AND o.locked_until > now()
     AND i.tenant_id = o.invite_tenant_id AND i.id = o.invite_id AND i.accepted_at IS NULL;
  RETURN FOUND;
END $$;

CREATE FUNCTION auth.complete_email(p_outbox uuid, p_worker text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  UPDATE public.email_outbox o SET sent_at = now(), locked_by = NULL, locked_until = NULL, last_error = NULL
   WHERE o.id = p_outbox AND o.locked_by = p_worker AND o.sent_at IS NULL;
  RETURN FOUND;
END $$;

-- Retry with exponential backoff (30 s, 60 s, 120 s ...); after 8 attempts the row stays unsent for a person to see.
CREATE FUNCTION auth.fail_email(p_outbox uuid, p_worker text, p_error text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  UPDATE public.email_outbox o
     SET last_error = left(p_error, 200), locked_by = NULL, locked_until = NULL,
         next_attempt_at = now() + make_interval(secs => 30 * power(2, o.attempts - 1)::integer)
   WHERE o.id = p_outbox AND o.locked_by = p_worker AND o.sent_at IS NULL;
  RETURN FOUND;
END $$;

-- Consumes a login token and signs the user in: one transaction, one winner. The token must exist, be unused,
-- unexpired and have been issued to exactly this address. A new address becomes a user here (sign-up).
-- A session is born only here and in auth.accept_invite: there is no function that makes a session for a given user.
CREATE FUNCTION auth.sign_in(p_token_hash bytea, p_email text, p_session_hash bytea, p_absolute_seconds integer)
  RETURNS TABLE (user_id uuid, next_path text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_next text; v_user uuid; v_tenant uuid;
BEGIN
  UPDATE public.login_tokens t SET consumed_at = now()
   WHERE t.token_hash = p_token_hash AND t.email = lower(p_email) AND t.consumed_at IS NULL AND t.expires_at > now()
  RETURNING t.next_path INTO v_next;
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO public.users AS u (email, last_sign_in_at) VALUES (lower(p_email), now())
  ON CONFLICT (email) DO UPDATE SET last_sign_in_at = now()
  RETURNING u.id INTO v_user;

  -- The tenant to open: the one used last if the user still belongs to it, else the oldest membership, else none.
  SELECT m.tenant_id INTO v_tenant FROM public.memberships m
   WHERE m.user_id = v_user AND (m.role <> 'advisor' OR m.advisor_expires_at > now())
   ORDER BY (m.tenant_id = (SELECT u2.last_tenant_id FROM public.users u2 WHERE u2.id = v_user)) DESC NULLS LAST, m.created_at
   LIMIT 1;

  INSERT INTO public.sessions (id_hash, user_id, tenant_id, expires_at)
  VALUES (p_session_hash, v_user, v_tenant, now() + make_interval(secs => p_absolute_seconds));
  RETURN QUERY SELECT v_user, v_next;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Sessions
-- ---------------------------------------------------------------------------------------------------------------

-- Who is behind this session id? Nothing for an unknown, revoked, idle-expired or absolutely expired session.
-- The tenant and the role are read from the memberships NOW, so a removed member or an expired advisor loses access
-- on the next request even if a session row still points at the tenant. last_seen_at slides at most once a minute.
CREATE FUNCTION auth.resolve_session(p_hash bytea, p_idle_seconds integer)
  RETURNS TABLE (user_id uuid, email text, tenant_id uuid, role text, authenticated_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_user uuid; v_tenant uuid; v_auth timestamptz; v_seen timestamptz; v_email text; v_role text;
BEGIN
  SELECT s.user_id, s.tenant_id, s.authenticated_at, s.last_seen_at INTO v_user, v_tenant, v_auth, v_seen
    FROM public.sessions s
   WHERE s.id_hash = p_hash AND s.expires_at > now() AND s.last_seen_at > now() - make_interval(secs => p_idle_seconds);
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
  RETURN QUERY SELECT v_user, v_email, v_tenant, v_role, v_auth;
END $$;

-- New session id (and optionally another tenant) for a live session of the CONTEXT user. The absolute lifetime and
-- the sign-in time carry over: a rotation neither extends the session nor counts as a fresh sign-in.
CREATE FUNCTION auth.switch_session(p_old bytea, p_new bytea, p_tenant uuid, p_idle_seconds integer) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_user uuid := app.current_user_id();
BEGIN
  IF v_user IS NULL THEN RETURN false; END IF;
  IF p_tenant IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.memberships m
        WHERE m.tenant_id = p_tenant AND m.user_id = v_user AND (m.role <> 'advisor' OR m.advisor_expires_at > now())) THEN
    RETURN false;
  END IF;
  UPDATE public.sessions s SET id_hash = p_new, tenant_id = p_tenant, last_seen_at = now()
   WHERE s.id_hash = p_old AND s.user_id = v_user AND s.expires_at > now()
     AND s.last_seen_at > now() - make_interval(secs => p_idle_seconds);
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_tenant IS NOT NULL THEN UPDATE public.users u SET last_tenant_id = p_tenant WHERE u.id = v_user; END IF;
  RETURN true;
END $$;

CREATE FUNCTION auth.revoke_session(p_hash bytea) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  DELETE FROM public.sessions s WHERE s.id_hash = p_hash;
  RETURN FOUND;
END $$;

-- "Sign out everywhere": every session of the user behind this session id, this one included.
CREATE FUNCTION auth.revoke_all_sessions(p_hash bytea) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_count integer;
BEGIN
  DELETE FROM public.sessions s WHERE s.user_id = (SELECT s2.user_id FROM public.sessions s2 WHERE s2.id_hash = p_hash);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Tenants and invitations (user context: app.user_id set by withUser)
-- ---------------------------------------------------------------------------------------------------------------

-- Creates a company; the caller becomes its owner; the session moves to it under a new id. One transaction.
-- At most 5 companies per user (a cheap brake on abuse). This closes the open question of ADR-0008: the app role
-- still cannot INSERT into tenants, only call this.
CREATE FUNCTION auth.create_tenant(p_name text, p_old bytea, p_new bytea, p_idle_seconds integer) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_user uuid := app.current_user_id(); v_tenant uuid;
BEGIN
  IF v_user IS NULL OR NOT EXISTS (SELECT 1 FROM public.sessions s WHERE s.id_hash = p_old AND s.user_id = v_user) THEN
    RAISE EXCEPTION 'no session for this user' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM public.memberships m WHERE m.user_id = v_user AND m.role = 'owner') >= 5 THEN
    RAISE EXCEPTION 'too many companies' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.tenants (name) VALUES (p_name) RETURNING id INTO v_tenant;
  INSERT INTO public.memberships (tenant_id, user_id, role) VALUES (v_tenant, v_user, 'owner');
  IF NOT auth.switch_session(p_old, p_new, v_tenant, p_idle_seconds) THEN
    RAISE EXCEPTION 'session expired' USING ERRCODE = '42501';
  END IF;
  RETURN v_tenant;
END $$;

-- The companies of the context user, with the role in each. Expired advisor access is not listed.
CREATE FUNCTION auth.my_tenants() RETURNS TABLE (tenant_id uuid, name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
  SELECT t.id, t.name, m.role FROM public.memberships m JOIN public.tenants t ON t.id = m.tenant_id
   WHERE m.user_id = app.current_user_id() AND (m.role <> 'advisor' OR m.advisor_expires_at > now())
   ORDER BY t.name, t.id
  $$;

-- Members of the CURRENT tenant with their address, for every role that may read it.
CREATE FUNCTION auth.team() RETURNS TABLE (user_id uuid, email text, role text, advisor_expires_at timestamptz, created_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
  SELECT m.user_id, u.email, m.role, m.advisor_expires_at, m.created_at
    FROM public.memberships m JOIN public.users u ON u.id = m.user_id
   WHERE m.tenant_id = app.current_tenant_id() AND app.can_read(m.tenant_id)
   ORDER BY m.created_at, u.email
  $$;

-- Any member leaves the current company (a member cannot delete memberships directly: only owners may). The last
-- owner cannot leave; the trigger of migration 0009 refuses, whoever deletes. Their sessions in it end there.
CREATE FUNCTION auth.leave_company() RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  DELETE FROM public.memberships m WHERE m.tenant_id = app.current_tenant_id() AND m.user_id = app.current_user_id();
  RETURN FOUND;
END $$;

-- Owner only. Invites an address into the current tenant and queues the mail; inviting the same address again
-- replaces the open invitation (new role, new 7 days, new mail). An advisor gets an end date within a year.
CREATE FUNCTION auth.create_invite(p_email text, p_role text, p_advisor_expires_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_tenant uuid := app.current_tenant_id(); v_user uuid := app.current_user_id(); v_id uuid; v_email text := lower(p_email);
BEGIN
  IF v_tenant IS NULL OR NOT app.is_owner(v_tenant) THEN
    RAISE EXCEPTION 'only an owner may invite' USING ERRCODE = '42501';
  END IF;
  IF p_role NOT IN ('owner', 'member', 'advisor')
     OR (p_role = 'advisor') <> (p_advisor_expires_at IS NOT NULL)
     OR (p_advisor_expires_at IS NOT NULL AND (p_advisor_expires_at <= now() OR p_advisor_expires_at > now() + interval '366 days')) THEN
    RAISE EXCEPTION 'invalid role or advisor end date' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
              WHERE m.tenant_id = v_tenant AND u.email = v_email) THEN
    RAISE EXCEPTION 'already a member' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM public.invites i WHERE i.tenant_id = v_tenant AND i.accepted_at IS NULL AND i.email <> v_email) >= 20 THEN
    RAISE EXCEPTION 'too many open invitations' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.invites AS i (tenant_id, email, role, advisor_expires_at, invited_by, expires_at)
  VALUES (v_tenant, v_email, p_role, p_advisor_expires_at, v_user, now() + interval '7 days')
  ON CONFLICT (tenant_id, email) WHERE accepted_at IS NULL DO UPDATE
    SET role = excluded.role, advisor_expires_at = excluded.advisor_expires_at, invited_by = excluded.invited_by,
        expires_at = excluded.expires_at, token_hash = NULL, created_at = now()
  RETURNING i.id INTO v_id;
  INSERT INTO public.email_outbox (kind, email, invite_tenant_id, invite_id) VALUES ('invite', v_email, v_tenant, v_id);
  RETURN v_id;
END $$;

-- Owner only: sends the invitation again (new token, 7 days from now).
CREATE FUNCTION auth.resend_invite(p_invite uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_tenant uuid := app.current_tenant_id(); v_email text;
BEGIN
  IF v_tenant IS NULL OR NOT app.is_owner(v_tenant) THEN
    RAISE EXCEPTION 'only an owner may invite' USING ERRCODE = '42501';
  END IF;
  UPDATE public.invites i SET expires_at = now() + interval '7 days', token_hash = NULL
   WHERE i.tenant_id = v_tenant AND i.id = p_invite AND i.accepted_at IS NULL
     AND (i.advisor_expires_at IS NULL OR i.advisor_expires_at > now())
  RETURNING i.email INTO v_email;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.email_outbox (kind, email, invite_tenant_id, invite_id) VALUES ('invite', v_email, v_tenant, p_invite);
  RETURN true;
END $$;

-- Accepts an invitation and signs the invited address in, in one transaction. The mailbox that received the token
-- proves the address, exactly as for a login link, so the user is the one the invitation names. The address in the
-- link must match the one on the invitation. A second use, an expired invitation, an advisor period that has ended,
-- and an address that is already a member all return nothing (the last one raises, so the invitation stays open).
CREATE FUNCTION auth.accept_invite(p_token_hash bytea, p_email text, p_session_hash bytea, p_absolute_seconds integer)
  RETURNS TABLE (user_id uuid, tenant_id uuid)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_tenant uuid; v_role text; v_advisor timestamptz; v_user uuid;
BEGIN
  UPDATE public.invites i SET accepted_at = now()
   WHERE i.token_hash = p_token_hash AND i.email = lower(p_email) AND i.accepted_at IS NULL AND i.expires_at > now()
     AND (i.advisor_expires_at IS NULL OR i.advisor_expires_at > now())
  RETURNING i.tenant_id, i.role, i.advisor_expires_at INTO v_tenant, v_role, v_advisor;
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO public.users AS u (email, last_sign_in_at) VALUES (lower(p_email), now())
  ON CONFLICT (email) DO UPDATE SET last_sign_in_at = now()
  RETURNING u.id INTO v_user;

  IF EXISTS (SELECT 1 FROM public.memberships m WHERE m.tenant_id = v_tenant AND m.user_id = v_user) THEN
    RAISE EXCEPTION 'already a member' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.memberships (tenant_id, user_id, role, advisor_expires_at) VALUES (v_tenant, v_user, v_role, v_advisor);
  UPDATE public.users u SET last_tenant_id = v_tenant WHERE u.id = v_user;
  INSERT INTO public.sessions (id_hash, user_id, tenant_id, expires_at)
  VALUES (p_session_hash, v_user, v_tenant, now() + make_interval(secs => p_absolute_seconds));
  RETURN QUERY SELECT v_user, v_tenant;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Housekeeping (the worker calls it)
-- ---------------------------------------------------------------------------------------------------------------

-- Deletes what has no use any more: tokens a day after they expired, sessions that are expired or idle, rate-limit
-- windows and mail rows older than a day, accepted invitations after 30 days. Returns the number of rows removed.
CREATE FUNCTION auth.purge_expired(p_idle_seconds integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE v_total integer := 0; v_n integer;
BEGIN
  DELETE FROM public.login_tokens WHERE expires_at < now() - interval '1 day';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.sessions WHERE expires_at < now() OR last_seen_at < now() - make_interval(secs => p_idle_seconds);
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.rate_limits WHERE window_start < now() - interval '1 day';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.email_outbox WHERE created_at < now() - interval '1 day';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.invites WHERE accepted_at < now() - interval '30 days' OR expires_at < now() - interval '30 days';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  RETURN v_total;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Privileges: nothing by default, then exactly what each role needs.
-- ---------------------------------------------------------------------------------------------------------------

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA auth FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  auth.request_login(text, text, text, text, integer, integer, integer),
  auth.sign_in(bytea, text, bytea, integer),
  auth.resolve_session(bytea, integer),
  auth.switch_session(bytea, bytea, uuid, integer),
  auth.revoke_session(bytea),
  auth.revoke_all_sessions(bytea),
  auth.create_tenant(text, bytea, bytea, integer),
  auth.my_tenants(),
  auth.team(),
  auth.leave_company(),
  auth.create_invite(text, text, timestamptz),
  auth.resend_invite(uuid),
  auth.accept_invite(bytea, text, bytea, integer)
  TO durchschlag_app;

GRANT EXECUTE ON FUNCTION
  auth.claim_emails(text, integer, integer),
  auth.issue_login_token(uuid, text, bytea, integer),
  auth.issue_invite_token(uuid, text, bytea),
  auth.complete_email(uuid, text),
  auth.fail_email(uuid, text, text),
  auth.purge_expired(integer)
  TO durchschlag_worker;
