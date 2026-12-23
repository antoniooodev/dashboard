ALTER TABLE workspace_lifecycle_events
  ADD COLUMN clone_source_id uuid REFERENCES workspaces,
  ADD COLUMN clone_snapshot text,
  ADD CHECK ((clone_source_id IS NULL AND clone_snapshot IS NULL) OR (
    clone_source_id IS NOT NULL AND clone_snapshot IS NOT NULL AND clone_snapshot ~ '^[0-9a-f]{64}$'
    AND revision=1 AND request_id IS NOT NULL AND state='draft' AND workspace_defaults_revision IS NULL
  ));

CREATE POLICY read_clone_workspace_teams ON workspace_teams FOR SELECT TO CURRENT_USER
  USING (workspace_id::text IN (current_setting('app.workspace_clone_source',true),
    current_setting('app.workspace_clone_target',true)));
CREATE POLICY insert_clone_workspace_teams ON workspace_teams FOR INSERT TO CURRENT_USER
  WITH CHECK (workspace_id::text=current_setting('app.workspace_clone_target',true));

CREATE FUNCTION require_workspace_clone_source(target uuid, session_digest text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE source_grant_expiry timestamptz;
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace cloning denied';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  SELECT expires_at INTO source_grant_expiry FROM public.platform_workspace_operators
    WHERE workspace_id=target AND operator_id=public.app_user_id() AND expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND OR source_grant_expiry<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace cloning denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
END $$;

CREATE FUNCTION workspace_clone_snapshot(target uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE snapshot jsonb;
BEGIN
  PERFORM set_config('app.workspace_clone_source',target::text,true);
  SELECT jsonb_build_object(
    'modules',coalesce((SELECT jsonb_agg(module ORDER BY module) FROM public.workspace_modules WHERE workspace_id=target),'[]'),
    'timezone',coalesce((SELECT timezone FROM public.workspace_timezone_settings WHERE workspace_id=target),'UTC'),
    'quota_bytes',(SELECT quota_bytes::text FROM public.workspace_storage_policies WHERE workspace_id=target),
    'retention_days',(SELECT retention_days FROM public.workspace_storage_policies WHERE workspace_id=target),
    'departments',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'parent_id',parent_id) ORDER BY id)
      FROM public.workspace_departments WHERE workspace_id=target),'[]'),
    'teams',coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'department_id',d.department_id) ORDER BY t.id)
      FROM public.workspace_teams t LEFT JOIN public.workspace_team_departments d ON (d.workspace_id,d.team_id)=(t.workspace_id,t.id)
      WHERE t.workspace_id=target),'[]')
  ) INTO snapshot;
  PERFORM set_config('app.workspace_clone_source','',true);
  RETURN snapshot;
END $$;

CREATE FUNCTION workspace_clone_fingerprint(snapshot jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
  SELECT encode(sha256(convert_to(snapshot::text,'UTF8')),'hex');
$$;

CREATE FUNCTION preview_workspace_clone(session_digest text, source uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE snapshot jsonb;
BEGIN
  PERFORM public.require_workspace_clone_source(source,session_digest);
  IF NOT EXISTS (SELECT FROM public.platform_workspace_provisioners
      WHERE operator_id=public.app_user_id() AND expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace cloning denied';
  END IF;
  snapshot := public.workspace_clone_snapshot(source);
  RETURN (snapshot - 'departments' - 'teams') || jsonb_build_object(
    'department_count',jsonb_array_length(snapshot->'departments'),
    'team_count',jsonb_array_length(snapshot->'teams'),
    'snapshot',public.workspace_clone_fingerprint(snapshot));
END $$;

CREATE FUNCTION apply_workspace_clone_structure(target uuid, snapshot jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF snapshot->>'timezone'<>'UTC' THEN
    INSERT INTO public.workspace_timezone_settings(workspace_id,timezone,revision)
      VALUES(target,snapshot->>'timezone',1);
  END IF;
  PERFORM set_config('app.workspace_clone_target',target::text,true);
  WITH departments AS MATERIALIZED (
    SELECT d.*,gen_random_uuid() AS new_id
    FROM jsonb_to_recordset(snapshot->'departments') AS d(id uuid,name text,parent_id uuid)
  ), teams AS MATERIALIZED (
    SELECT t.*,gen_random_uuid() AS new_id
    FROM jsonb_to_recordset(snapshot->'teams') AS t(id uuid,name text,department_id uuid)
  ), inserted_departments AS (
    INSERT INTO public.workspace_departments(workspace_id,id,name,parent_id,revision)
    SELECT target,d.new_id,d.name,parent.new_id,1 FROM departments d
    LEFT JOIN departments parent ON parent.id=d.parent_id RETURNING id
  ), inserted_teams AS (
    INSERT INTO public.workspace_teams(workspace_id,id,name,revision)
    SELECT target,new_id,name,1 FROM teams RETURNING id
  )
  INSERT INTO public.workspace_team_departments(workspace_id,team_id,department_id)
    SELECT target,new_team.id,new_department.id FROM teams t
      JOIN inserted_teams new_team ON new_team.id=t.new_id
      JOIN departments d ON d.id=t.department_id
      JOIN inserted_departments new_department ON new_department.id=d.new_id;
  PERFORM set_config('app.workspace_clone_target','',true);
END $$;

CREATE FUNCTION provision_platform_workspace(session_digest text, request_key uuid, next_name text,
  source uuid, expected_snapshot text)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        grant_row public.platform_workspace_provisioners%ROWTYPE;
        workspace_row public.workspaces%ROWTYPE;
        receipt public.workspace_lifecycle_events%ROWTYPE;
        defaults public.platform_workspace_default_events%ROWTYPE;
        snapshot jsonb;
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

  IF source IS NOT NULL THEN
    PERFORM public.require_workspace_clone_source(source,session_digest);
  END IF;

  SELECT e.* INTO receipt FROM public.workspace_lifecycle_events e WHERE e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    SELECT g.expires_at INTO replay_scope_expiry FROM public.platform_workspace_operators g WHERE g.operator_id=actor
      AND g.workspace_id=receipt.workspace_id AND g.expires_at>clock_timestamp() FOR SHARE;
    IF NOT FOUND OR replay_scope_expiry<=clock_timestamp() OR grant_row.expires_at<=clock_timestamp() THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace lifecycle access denied';
    END IF;
    PERFORM public.require_workspace_module_mfa(session_digest);
    IF receipt.name<>btrim(next_name) OR receipt.clone_source_id IS DISTINCT FROM source
       OR receipt.clone_snapshot IS DISTINCT FROM expected_snapshot THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace creation key is already in use';
    END IF;
    SELECT w.* INTO workspace_row FROM public.workspaces w WHERE w.id=receipt.workspace_id;
  ELSE
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('platform_workspace_defaults',4422));
    IF grant_row.expires_at<=clock_timestamp() THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace creation denied';
    END IF;
    PERFORM public.require_workspace_module_mfa(session_digest);
    IF source IS NULL THEN
      SELECT * INTO defaults FROM public.platform_workspace_default_events ORDER BY revision DESC LIMIT 1;
    ELSE
      snapshot := public.workspace_clone_snapshot(source);
      IF public.workspace_clone_fingerprint(snapshot) IS DISTINCT FROM expected_snapshot THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace configuration changed';
      END IF;
      defaults.modules := ARRAY(SELECT jsonb_array_elements_text(snapshot->'modules'));
      defaults.quota_bytes := (snapshot->>'quota_bytes')::bigint;
      defaults.retention_days := (snapshot->>'retention_days')::integer;
    END IF;
    INSERT INTO public.workspaces(name,lifecycle) VALUES(btrim(next_name),'draft') RETURNING * INTO workspace_row;
    INSERT INTO public.platform_workspace_operators(workspace_id,operator_id,issued_by,expires_at)
      VALUES(workspace_row.id,actor,grant_row.issued_by,grant_row.expires_at);
    IF defaults.quota_bytes IS NOT NULL THEN
      INSERT INTO public.workspace_storage_policies(workspace_id,quota_bytes,retention_days)
        VALUES(workspace_row.id,defaults.quota_bytes,defaults.retention_days);
    END IF;
    INSERT INTO public.workspace_modules(workspace_id,module)
      SELECT workspace_row.id,module FROM unnest(defaults.modules) AS initial(module);
    IF source IS NOT NULL THEN
      PERFORM public.apply_workspace_clone_structure(workspace_row.id,snapshot);
    END IF;
    INSERT INTO public.workspace_lifecycle_events(workspace_id,revision,actor_id,name,state,request_id,
      workspace_defaults_revision,clone_source_id,clone_snapshot)
      VALUES(workspace_row.id,workspace_row.lifecycle_revision,actor,workspace_row.name,workspace_row.lifecycle,
        request_key,defaults.revision,source,expected_snapshot);
  END IF;
  RETURN QUERY SELECT workspace_row.id,workspace_row.name,workspace_row.lifecycle,workspace_row.lifecycle_revision;
END $$;

CREATE OR REPLACE FUNCTION create_platform_workspace(session_digest text, request_key uuid, next_name text)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT * FROM public.provision_platform_workspace(session_digest,request_key,next_name,NULL,NULL);
$$;

CREATE FUNCTION clone_platform_workspace(session_digest text, request_key uuid, next_name text, source uuid, snapshot text)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF source IS NULL OR snapshot IS NULL OR snapshot !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace clone configuration';
  END IF;
  RETURN QUERY SELECT * FROM public.provision_platform_workspace(session_digest,request_key,next_name,source,snapshot);
END $$;

REVOKE ALL ON FUNCTION require_workspace_clone_source(uuid,text), workspace_clone_snapshot(uuid),
  workspace_clone_fingerprint(jsonb), apply_workspace_clone_structure(uuid,jsonb),
  provision_platform_workspace(text,uuid,text,uuid,text), preview_workspace_clone(text,uuid),
  clone_platform_workspace(text,uuid,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION preview_workspace_clone(text,uuid), clone_platform_workspace(text,uuid,text,uuid,text)
  TO dashboard_runtime;
