CREATE TABLE workspace_configuration_templates (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES identities,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120 AND name=btrim(name)),
  sections text[] NOT NULL,
  source_snapshot text NOT NULL CHECK (source_snapshot ~ '^[0-9a-f]{64}$'),
  configuration jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retired_at timestamptz,
  PRIMARY KEY(workspace_id,id)
);
CREATE INDEX workspace_configuration_templates_active
  ON workspace_configuration_templates(workspace_id,actor_id,name,id) WHERE retired_at IS NULL;

ALTER TABLE workspace_configuration_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_configuration_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY manage_workspace_configuration_templates ON workspace_configuration_templates
  TO CURRENT_USER USING (actor_id=app_user_id()) WITH CHECK (actor_id=app_user_id());

ALTER TABLE workspace_lifecycle_events
  ADD COLUMN clone_sections text[],
  ADD COLUMN clone_template_id uuid,
  ADD FOREIGN KEY (clone_source_id,clone_template_id) REFERENCES workspace_configuration_templates(workspace_id,id),
  ADD CHECK (clone_sections IS NULL OR clone_source_id IS NOT NULL),
  ADD CHECK (clone_template_id IS NULL OR clone_sections IS NOT NULL);

CREATE FUNCTION normalize_workspace_clone_sections(sections text[]) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE allowed constant text[] := ARRAY['modules','timezone','structure','storage'];
BEGIN
  IF cardinality(sections) NOT BETWEEN 1 AND 4 OR array_ndims(sections)<>1
     OR array_position(sections,NULL) IS NOT NULL OR NOT sections <@ allowed
     OR (SELECT count(DISTINCT section) FROM unnest(sections) section)<>cardinality(sections) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace configuration sections';
  END IF;
  RETURN ARRAY(SELECT section FROM unnest(allowed) section WHERE section=ANY(sections));
END $$;

CREATE FUNCTION select_workspace_clone_sections(configuration jsonb, sections text[]) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
BEGIN
  IF 'modules'=ANY(sections) AND (configuration->'modules') ? 'storage'
     AND (NOT 'storage'=ANY(sections) OR configuration->>'quota_bytes' IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='The Storage module requires a Storage policy';
  END IF;
  RETURN jsonb_build_object(
    'modules',CASE WHEN 'modules'=ANY(sections) THEN configuration->'modules' ELSE '[]'::jsonb END,
    'timezone',CASE WHEN 'timezone'=ANY(sections) THEN configuration->>'timezone' ELSE 'UTC' END,
    'quota_bytes',CASE WHEN 'storage'=ANY(sections) THEN configuration->>'quota_bytes' END,
    'retention_days',CASE WHEN 'storage'=ANY(sections) THEN configuration->'retention_days' END,
    'departments',CASE WHEN 'structure'=ANY(sections) THEN configuration->'departments' ELSE '[]'::jsonb END,
    'teams',CASE WHEN 'structure'=ANY(sections) THEN configuration->'teams' ELSE '[]'::jsonb END
  );
END $$;

CREATE FUNCTION require_workspace_template_access(session_digest text, source uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE provision_expiry timestamptz;
BEGIN
  SELECT g.expires_at INTO provision_expiry FROM public.platform_workspace_provisioners g
  WHERE g.operator_id=public.app_user_id() AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace template access denied';
  END IF;
  PERFORM public.require_workspace_clone_source(source,session_digest);
  IF provision_expiry<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace template access denied';
  END IF;
END $$;

CREATE FUNCTION workspace_clone_preview(configuration jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,public AS $$
  SELECT (configuration - 'departments' - 'teams') || jsonb_build_object(
    'department_count',jsonb_array_length(configuration->'departments'),
    'team_count',jsonb_array_length(configuration->'teams'),
    'snapshot',public.workspace_clone_fingerprint(configuration));
$$;

CREATE FUNCTION list_workspace_configuration_templates(session_digest text, source uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_workspace_template_access(session_digest,source);
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id',t.id,'name',t.name,'sections',t.sections,'preview',public.workspace_clone_preview(t.configuration))
      ORDER BY t.name,t.id)
    FROM public.workspace_configuration_templates t
    WHERE t.workspace_id=source AND t.actor_id=public.app_user_id() AND t.retired_at IS NULL
  ),'[]'::jsonb);
END $$;

CREATE FUNCTION save_workspace_configuration_template(session_digest text, source uuid, request_key uuid,
  next_name text, expected_snapshot text, selected_sections text[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        reviewed_sections text[];
        template public.workspace_configuration_templates%ROWTYPE;
        configuration jsonb;
BEGIN
  IF request_key IS NULL OR next_name IS NULL OR length(btrim(next_name)) NOT BETWEEN 1 AND 120
     OR expected_snapshot IS NULL OR expected_snapshot !~ '^[0-9a-f]{64}$' OR selected_sections IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace template';
  END IF;
  reviewed_sections := public.normalize_workspace_clone_sections(selected_sections);
  PERFORM pg_advisory_xact_lock(hashtextextended(source::text,7418));
  PERFORM public.require_workspace_template_access(session_digest,source);
  SELECT t.* INTO template FROM public.workspace_configuration_templates t
    WHERE t.workspace_id=source AND t.id=request_key;
  IF FOUND THEN
    IF ROW(template.name,template.source_snapshot,template.sections,template.retired_at)
       IS DISTINCT FROM ROW(btrim(next_name),expected_snapshot,reviewed_sections,NULL::timestamptz) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace template request key is already in use';
    END IF;
    RETURN template.id;
  END IF;
  IF (SELECT count(*) FROM public.workspace_configuration_templates t
      WHERE t.workspace_id=source AND t.actor_id=actor AND t.retired_at IS NULL)>=50 THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Workspace template limit reached';
  END IF;
  configuration := public.workspace_clone_snapshot(source);
  IF public.workspace_clone_fingerprint(configuration) IS DISTINCT FROM expected_snapshot THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace configuration changed';
  END IF;
  INSERT INTO public.workspace_configuration_templates(
    workspace_id,id,actor_id,name,sections,source_snapshot,configuration
  ) VALUES(source,request_key,actor,btrim(next_name),reviewed_sections,expected_snapshot,
    public.select_workspace_clone_sections(configuration,reviewed_sections))
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace template request key is already in use';
  END IF;
  RETURN request_key;
END $$;

CREATE FUNCTION retire_workspace_configuration_template(session_digest text, source uuid, template_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_workspace_template_access(session_digest,source);
  UPDATE public.workspace_configuration_templates t SET retired_at=coalesce(t.retired_at,clock_timestamp())
  WHERE t.workspace_id=source AND t.id=template_id AND t.actor_id=public.app_user_id();
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Workspace template unavailable';
  END IF;
END $$;

CREATE FUNCTION provision_platform_workspace(session_digest text, request_key uuid, next_name text,
  source uuid, expected_snapshot text, sections text[], template_id uuid)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        grant_row public.platform_workspace_provisioners%ROWTYPE;
        workspace_row public.workspaces%ROWTYPE;
        receipt public.workspace_lifecycle_events%ROWTYPE;
        defaults public.platform_workspace_default_events%ROWTYPE;
        snapshot jsonb;
        template public.workspace_configuration_templates%ROWTYPE;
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
    sections := public.normalize_workspace_clone_sections(sections);
    IF template_id IS NOT NULL THEN
      SELECT t.* INTO template FROM public.workspace_configuration_templates t
      WHERE t.workspace_id=source AND t.id=template_id AND t.actor_id=actor AND t.retired_at IS NULL
      FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Workspace template unavailable';
      END IF;
      IF sections IS DISTINCT FROM template.sections THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace template does not match the reviewed selection';
      END IF;
    END IF;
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
       OR receipt.clone_snapshot IS DISTINCT FROM expected_snapshot
       OR receipt.clone_sections IS DISTINCT FROM sections
       OR receipt.clone_template_id IS DISTINCT FROM template_id THEN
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
      IF template_id IS NULL THEN
        snapshot := public.workspace_clone_snapshot(source);
      ELSE
        snapshot := template.configuration;
      END IF;
      IF public.workspace_clone_fingerprint(snapshot) IS DISTINCT FROM expected_snapshot THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace configuration changed';
      END IF;
      IF template_id IS NULL AND sections IS NOT NULL THEN
        snapshot := public.select_workspace_clone_sections(snapshot,sections);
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
      workspace_defaults_revision,clone_source_id,clone_snapshot,clone_sections,clone_template_id)
      VALUES(workspace_row.id,workspace_row.lifecycle_revision,actor,workspace_row.name,workspace_row.lifecycle,
        request_key,defaults.revision,source,expected_snapshot,sections,template_id);
  END IF;
  RETURN QUERY SELECT workspace_row.id,workspace_row.name,workspace_row.lifecycle,workspace_row.lifecycle_revision;
END $$;


CREATE OR REPLACE FUNCTION provision_platform_workspace(session_digest text, request_key uuid, next_name text,
  source uuid, expected_snapshot text)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT * FROM public.provision_platform_workspace(session_digest,request_key,next_name,source,expected_snapshot,NULL,NULL)
$$;

CREATE FUNCTION clone_platform_workspace(session_digest text, request_key uuid, next_name text, source uuid,
  snapshot text, sections text[], template_id uuid)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF source IS NULL OR snapshot IS NULL OR snapshot !~ '^[0-9a-f]{64}$'
     OR (template_id IS NOT NULL AND sections IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace clone configuration';
  END IF;
  RETURN QUERY SELECT * FROM public.provision_platform_workspace(session_digest,request_key,next_name,source,snapshot,sections,template_id);
END $$;

REVOKE ALL ON FUNCTION normalize_workspace_clone_sections(text[]), select_workspace_clone_sections(jsonb,text[]),
  require_workspace_template_access(text,uuid), workspace_clone_preview(jsonb),
  list_workspace_configuration_templates(text,uuid), save_workspace_configuration_template(text,uuid,uuid,text,text,text[]),
  retire_workspace_configuration_template(text,uuid,uuid), provision_platform_workspace(text,uuid,text,uuid,text,text[],uuid),
  clone_platform_workspace(text,uuid,text,uuid,text,text[],uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_workspace_configuration_templates(text,uuid),
  save_workspace_configuration_template(text,uuid,uuid,text,text,text[]), retire_workspace_configuration_template(text,uuid,uuid),
  clone_platform_workspace(text,uuid,text,uuid,text,text[],uuid) TO dashboard_runtime;
