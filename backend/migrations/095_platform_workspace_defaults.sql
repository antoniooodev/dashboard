CREATE TABLE platform_workspace_default_events (
  revision integer PRIMARY KEY CHECK (revision>0),
  actor_id uuid NOT NULL REFERENCES identities,
  request_id uuid NOT NULL,
  modules text[] NOT NULL,
  quota_bytes bigint CHECK (quota_bytes>0),
  retention_days integer CHECK (retention_days BETWEEN 0 AND 36500),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(actor_id,request_id),
  CHECK (modules <@ ARRAY['calendar','finance','notes','projects','storage','tasks']::text[]),
  CHECK ((quota_bytes IS NULL)=(retention_days IS NULL)),
  CHECK (NOT 'storage'=ANY(modules) OR quota_bytes IS NOT NULL),
  CHECK (NOT modules && ARRAY['calendar','tasks']::text[] OR 'projects'=ANY(modules))
);

ALTER TABLE platform_workspace_default_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_workspace_default_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_platform_workspace_default_events ON platform_workspace_default_events
  FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_platform_workspace_default_events ON platform_workspace_default_events
  FOR INSERT TO CURRENT_USER WITH CHECK(true);

ALTER TABLE workspace_lifecycle_events
  ADD COLUMN workspace_defaults_revision integer REFERENCES platform_workspace_default_events(revision),
  ADD CHECK (workspace_defaults_revision IS NULL OR (revision=1 AND request_id IS NOT NULL AND state='draft'));
CREATE POLICY provision_initial_workspace_storage_policy ON workspace_storage_policies
  FOR INSERT TO CURRENT_USER WITH CHECK(EXISTS (
    SELECT FROM public.workspaces w WHERE w.id=workspace_id AND w.lifecycle='draft' AND w.lifecycle_revision=1
  ));

CREATE FUNCTION platform_workspace_defaults_payload(snapshot public.platform_workspace_default_events)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object(
    'revision',coalesce(snapshot.revision,0),
    'modules',coalesce(snapshot.modules,ARRAY[]::text[]),
    'storage',CASE WHEN snapshot.quota_bytes IS NOT NULL THEN jsonb_build_object(
      'quota_bytes',snapshot.quota_bytes::text,'retention_days',snapshot.retention_days
    ) END
  )
$$;

CREATE FUNCTION read_platform_workspace_defaults(session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE snapshot public.platform_workspace_default_events%ROWTYPE;
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace defaults access denied';
  END IF;
  SELECT * INTO snapshot FROM public.platform_workspace_default_events ORDER BY revision DESC LIMIT 1;
  RETURN public.platform_workspace_defaults_payload(snapshot);
END $$;

CREATE FUNCTION change_platform_workspace_defaults(
  session_digest text,expected_revision integer,next_modules text[],next_quota bigint,next_retention integer,request_key uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        current_revision integer;
        normalized_modules text[];
        snapshot public.platform_workspace_default_events%ROWTYPE;
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace defaults change denied';
  END IF;
  IF request_key IS NULL OR expected_revision IS NULL OR expected_revision<0 OR next_modules IS NULL
    OR NOT next_modules <@ ARRAY['calendar','finance','notes','projects','storage','tasks']::text[]
    OR array_position(next_modules,NULL) IS NOT NULL
    OR (next_quota IS NULL)<>(next_retention IS NULL)
    OR next_quota<=0 OR next_retention NOT BETWEEN 0 AND 36500 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace defaults';
  END IF;
  SELECT coalesce(array_agg(module ORDER BY module COLLATE "C"),ARRAY[]::text[])
    INTO normalized_modules FROM (SELECT DISTINCT module FROM unnest(next_modules) AS input(module)) input;
  IF cardinality(next_modules)<>cardinality(normalized_modules) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Duplicate workspace module defaults';
  END IF;
  IF ('storage'=ANY(next_modules) AND next_quota IS NULL)
    OR (next_modules && ARRAY['calendar','tasks']::text[] AND NOT 'projects'=ANY(next_modules)) THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='A default module dependency is unavailable';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('platform_workspace_defaults',4422));
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace defaults change denied';
  END IF;
  SELECT e.* INTO snapshot FROM public.platform_workspace_default_events e
  WHERE e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    IF ROW(snapshot.revision-1,snapshot.modules,snapshot.quota_bytes,snapshot.retention_days)
      IS DISTINCT FROM ROW(expected_revision,normalized_modules,next_quota,next_retention) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace defaults request key was already used';
    END IF;
    RETURN public.platform_workspace_defaults_payload(snapshot);
  END IF;

  SELECT * INTO snapshot FROM public.platform_workspace_default_events ORDER BY revision DESC LIMIT 1;
  current_revision := coalesce(snapshot.revision,0);
  IF expected_revision<>current_revision OR current_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace defaults revision changed';
  END IF;
  IF ROW(coalesce(snapshot.modules,ARRAY[]::text[]),snapshot.quota_bytes,snapshot.retention_days)
    IS NOT DISTINCT FROM ROW(normalized_modules,next_quota,next_retention) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace defaults already have that state';
  END IF;
  INSERT INTO public.platform_workspace_default_events(revision,actor_id,request_id,modules,quota_bytes,retention_days)
    VALUES(current_revision+1,actor,request_key,normalized_modules,next_quota,next_retention) RETURNING * INTO snapshot;
  RETURN public.platform_workspace_defaults_payload(snapshot);
END $$;

CREATE OR REPLACE FUNCTION create_platform_workspace(session_digest text, request_key uuid, next_name text)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        grant_row public.platform_workspace_provisioners%ROWTYPE;
        workspace_row public.workspaces%ROWTYPE;
        receipt public.workspace_lifecycle_events%ROWTYPE;
        defaults public.platform_workspace_default_events%ROWTYPE;
        replay_scope_expiry timestamptz;
BEGIN
  IF request_key IS NULL OR next_name IS NULL OR length(btrim(next_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace name or request key';
  END IF;
  SELECT g.* INTO grant_row FROM public.platform_workspace_provisioners g
    WHERE g.operator_id=actor AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace creation denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text||request_key::text,4671));
  IF grant_row.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace creation denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  SELECT e.* INTO receipt FROM public.workspace_lifecycle_events e WHERE e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    SELECT g.expires_at INTO replay_scope_expiry FROM public.platform_workspace_operators g WHERE g.operator_id=actor
      AND g.workspace_id=receipt.workspace_id AND g.expires_at>clock_timestamp() FOR SHARE;
    IF NOT FOUND OR replay_scope_expiry<=clock_timestamp() OR grant_row.expires_at<=clock_timestamp() THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace lifecycle access denied';
    END IF;
    PERFORM public.require_workspace_module_mfa(session_digest);
    IF receipt.name<>btrim(next_name) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace creation key is already in use';
    END IF;
    SELECT w.* INTO workspace_row FROM public.workspaces w WHERE w.id=receipt.workspace_id;
  ELSE
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('platform_workspace_defaults',4422));
    IF grant_row.expires_at<=clock_timestamp() THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace creation denied';
    END IF;
    PERFORM public.require_workspace_module_mfa(session_digest);
    SELECT * INTO defaults FROM public.platform_workspace_default_events ORDER BY revision DESC LIMIT 1;
    INSERT INTO public.workspaces(name,lifecycle) VALUES(btrim(next_name),'draft') RETURNING * INTO workspace_row;
    INSERT INTO public.platform_workspace_operators(workspace_id,operator_id,issued_by,expires_at)
      VALUES(workspace_row.id,actor,grant_row.issued_by,grant_row.expires_at);
    IF defaults.quota_bytes IS NOT NULL THEN
      INSERT INTO public.workspace_storage_policies(workspace_id,quota_bytes,retention_days)
        VALUES(workspace_row.id,defaults.quota_bytes,defaults.retention_days);
    END IF;
    INSERT INTO public.workspace_modules(workspace_id,module)
      SELECT workspace_row.id,module FROM unnest(defaults.modules) AS initial(module);
    INSERT INTO public.workspace_lifecycle_events(workspace_id,revision,actor_id,name,state,request_id,workspace_defaults_revision)
      VALUES(workspace_row.id,workspace_row.lifecycle_revision,actor,workspace_row.name,workspace_row.lifecycle,request_key,defaults.revision);
  END IF;
  RETURN QUERY SELECT workspace_row.id,workspace_row.name,workspace_row.lifecycle,workspace_row.lifecycle_revision;
END $$;

REVOKE ALL ON FUNCTION platform_workspace_defaults_payload(platform_workspace_default_events),
  read_platform_workspace_defaults(text),
  change_platform_workspace_defaults(text,integer,text[],bigint,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_platform_workspace_defaults(text),
  change_platform_workspace_defaults(text,integer,text[],bigint,integer,uuid) TO dashboard_runtime;
