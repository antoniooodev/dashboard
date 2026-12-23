CREATE TABLE workspace_feature_flag_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  feature text NOT NULL CHECK(feature IN ('project_guests','project_dashboard_templates')),
  revision integer NOT NULL CHECK(revision>0),
  enabled boolean NOT NULL,
  actor_id uuid NOT NULL REFERENCES identities,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,feature,revision)
);
ALTER TABLE workspace_feature_flag_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_feature_flag_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_workspace_feature_flags ON workspace_feature_flag_events FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_workspace_feature_flags ON workspace_feature_flag_events FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE FUNCTION workspace_feature_enabled(target uuid,flag text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT flag IN ('project_guests','project_dashboard_templates') AND coalesce((
    SELECT f.enabled FROM public.workspace_feature_flag_events f WHERE (f.workspace_id,f.feature)=(target,flag)
    ORDER BY f.revision DESC LIMIT 1
  ),true)
$$;

CREATE FUNCTION read_workspace_features(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT public.permitted_workspace(target) OR NOT EXISTS(
    SELECT FROM public.manageable_workspace_modules(target) module WHERE module='projects'
  ) THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN jsonb_agg(jsonb_build_object('feature',flag,'enabled',coalesce(current.enabled,true),
    'revision',coalesce(current.revision,0)) ORDER BY flag)
  FROM unnest(ARRAY['project_guests','project_dashboard_templates']) flag
  LEFT JOIN LATERAL (
    SELECT f.enabled,f.revision FROM public.workspace_feature_flag_events f WHERE (f.workspace_id,f.feature)=(target,flag)
    ORDER BY f.revision DESC LIMIT 1
  ) current ON true;
END $$;

CREATE FUNCTION change_workspace_feature(target uuid,session_digest text,flag text,expected integer,desired boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE current_revision integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.read_workspace_features(target,session_digest);
  IF flag IS NULL OR flag NOT IN ('project_guests','project_dashboard_templates') OR desired IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400';
  END IF;
  SELECT max(f.revision) INTO current_revision FROM public.workspace_feature_flag_events f
    WHERE (f.workspace_id,f.feature)=(target,flag);
  PERFORM public.check_scoped_role_revision(expected,current_revision);
  INSERT INTO public.workspace_feature_flag_events(workspace_id,feature,revision,enabled,actor_id)
    VALUES(target,flag,expected+1,desired,public.app_user_id());
  RETURN jsonb_build_object('feature',flag,'enabled',desired,'revision',expected+1);
END $$;

CREATE OR REPLACE FUNCTION active_guest_project_scope() RETURNS SETOF project_guest_grants
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT g.* FROM public.project_guest_grants g
  JOIN public.projects p ON (p.workspace_id,p.id,p.lead_id)=(g.workspace_id,g.project_id,g.issuer_id)
  WHERE g.account_id=public.app_user_id() AND g.expires_at>statement_timestamp()
    AND public.active_workspace_member(g.issuer_id,g.workspace_id)
    AND public.workspace_module_enabled(g.workspace_id,'projects')
    AND public.workspace_feature_enabled(g.workspace_id,'project_guests')
$$;
CREATE POLICY project_dashboard_feature ON project_dashboard_templates AS RESTRICTIVE FOR SELECT TO dashboard_runtime
  USING(public.workspace_feature_enabled(workspace_id,'project_dashboard_templates'));

CREATE FUNCTION revoke_workspace_custom_roles_on_departure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  WITH revoked AS (
    UPDATE public.workspace_custom_role_grants g SET expires_at=NULL,revision=g.revision+1
    WHERE (g.workspace_id,g.account_id)=(NEW.workspace_id,NEW.user_id) AND g.expires_at IS NOT NULL
    RETURNING g.*
  )
  INSERT INTO public.workspace_scoped_role_events(workspace_id,actor_id,command,subject_id,role_id,revision,state)
    SELECT g.workspace_id,coalesce(public.app_user_id(),NEW.user_id),'custom_grant',g.account_id,g.role_id,g.revision,
      '{"expires_at":null,"reason":"membership_ended"}'::jsonb FROM revoked g;
  RETURN NEW;
END $$;
CREATE TRIGGER revoke_departed_member_custom_roles AFTER UPDATE OF active,revoked_at ON memberships
  FOR EACH ROW WHEN ((OLD.active AND NOT NEW.active) OR (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL))
  EXECUTE FUNCTION revoke_workspace_custom_roles_on_departure();

REVOKE ALL ON FUNCTION workspace_feature_enabled(uuid,text),read_workspace_features(uuid,text),
  change_workspace_feature(uuid,text,text,integer,boolean),revoke_workspace_custom_roles_on_departure() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION workspace_feature_enabled(uuid,text),read_workspace_features(uuid,text),
  change_workspace_feature(uuid,text,text,integer,boolean) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION publish_project_dashboard_template(
  w uuid,project uuid,session_digest text,expected integer,selection text[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        prior public.project_dashboard_templates%ROWTYPE;
        version integer;
BEGIN
  IF expected IS NULL OR expected<0 OR expected=2147483647 OR (selection IS NOT NULL AND (
    cardinality(selection)>5 OR array_position(selection,NULL) IS NOT NULL OR
    NOT selection <@ ARRAY['activity','events','tasks','deadlines','projects']::text[] OR
    cardinality(selection)<>(SELECT count(DISTINCT value) FROM unnest(selection) value)
  )) THEN RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid project dashboard template'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,5321));
  IF public.workspace_feature_enabled(w,'project_dashboard_templates') IS NOT TRUE
    OR public.permitted_workspace(w) IS NOT TRUE OR public.workspace_module_enabled(w,'projects') IS NOT TRUE
    OR NOT EXISTS (SELECT FROM public.project_members m WHERE (m.workspace_id,m.project_id,m.user_id)=(w,project,actor))
  THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Project unavailable'; END IF;
  IF public.project_manager(w,project) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Project template publication denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  SELECT * INTO prior FROM public.project_dashboard_templates t
    WHERE (t.workspace_id,t.project_id)=(w,project) ORDER BY t.revision DESC LIMIT 1;
  version := coalesce(prior.revision,0);
  IF prior.widgets IS NOT DISTINCT FROM selection AND (expected=version OR expected=version-1) THEN
    RETURN jsonb_build_object('revision',version,'widgets',prior.widgets,'can_publish',true);
  END IF;
  IF expected<>version THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Project dashboard template changed'; END IF;
  INSERT INTO public.project_dashboard_templates(workspace_id,project_id,revision,actor_id,widgets)
    VALUES(w,project,version+1,actor,selection);
  RETURN jsonb_build_object('revision',version+1,'widgets',selection,'can_publish',true);
END $$;
