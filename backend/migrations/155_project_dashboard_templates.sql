CREATE TABLE project_dashboard_templates (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL,
  widgets text[] CHECK (widgets IS NULL OR (
    cardinality(widgets)<=5 AND array_position(widgets,NULL) IS NULL
    AND widgets <@ ARRAY['activity','events','tasks','deadlines','projects']::text[])),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,project_id,revision),
  FOREIGN KEY(workspace_id,project_id) REFERENCES projects,
  FOREIGN KEY(workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE project_dashboard_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_dashboard_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY read_project_dashboard_templates ON project_dashboard_templates FOR SELECT TO dashboard_runtime USING (
  permitted_workspace(workspace_id) AND workspace_module_enabled(workspace_id,'projects')
  AND EXISTS (SELECT FROM project_members m
    WHERE (m.workspace_id,m.project_id,m.user_id)=
    (project_dashboard_templates.workspace_id,project_dashboard_templates.project_id,app_user_id()))
);
CREATE POLICY control_project_dashboard_templates ON project_dashboard_templates TO CURRENT_USER USING (true);
GRANT SELECT ON project_dashboard_templates TO dashboard_runtime;

CREATE FUNCTION publish_project_dashboard_template(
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
  IF public.permitted_workspace(w) IS NOT TRUE OR public.workspace_module_enabled(w,'projects') IS NOT TRUE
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

REVOKE ALL ON FUNCTION publish_project_dashboard_template(uuid,uuid,text,integer,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION publish_project_dashboard_template(uuid,uuid,text,integer,text[]) TO dashboard_runtime;
