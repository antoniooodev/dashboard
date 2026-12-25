CREATE TABLE project_dependencies (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  prerequisite_id uuid NOT NULL,
  PRIMARY KEY (workspace_id,project_id,prerequisite_id),
  FOREIGN KEY (workspace_id,project_id) REFERENCES projects ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,prerequisite_id) REFERENCES projects ON DELETE CASCADE,
  CHECK (project_id<>prerequisite_id)
);
ALTER TABLE project_dependencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_dependencies FORCE ROW LEVEL SECURITY;
CREATE POLICY project_dependency_commands ON project_dependencies TO CURRENT_USER USING (true);
CREATE POLICY visible_project_dependencies ON project_dependencies FOR SELECT TO dashboard_runtime USING (
  EXISTS (SELECT FROM projects p WHERE p.workspace_id=project_dependencies.workspace_id AND p.id=project_dependencies.project_id)
  AND EXISTS (SELECT FROM projects p WHERE p.workspace_id=project_dependencies.workspace_id AND p.id=project_dependencies.prerequisite_id)
);
GRANT SELECT ON project_dependencies TO dashboard_runtime;

CREATE FUNCTION change_project_dependency(target uuid, project uuid, prerequisite uuid, enabled boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE OR
     public.workspace_module_enabled(target,'projects') IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Project dependencies unavailable';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,16502));
  IF public.project_manager(target,project) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Project unavailable for editing';
  END IF;
  IF enabled IS NOT TRUE THEN
    DELETE FROM public.project_dependencies d
    WHERE d.workspace_id=target AND d.project_id=project AND d.prerequisite_id=prerequisite;
    RETURN;
  END IF;
  IF project=prerequisite THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Project dependency creates a cycle';
  END IF;
  IF NOT EXISTS (SELECT FROM public.projects p WHERE p.workspace_id=target AND p.id=prerequisite) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Prerequisite project unavailable';
  END IF;
  IF EXISTS (
    WITH RECURSIVE reachable(id) AS (
      SELECT prerequisite
      UNION
      SELECT d.prerequisite_id FROM reachable n JOIN public.project_dependencies d
      ON d.workspace_id=target AND d.project_id=n.id
    ) SELECT FROM reachable WHERE id=project
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Project dependency creates a cycle';
  END IF;
  INSERT INTO public.project_dependencies(workspace_id,project_id,prerequisite_id)
    VALUES(target,project,prerequisite) ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION change_project_dependency(uuid,uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION change_project_dependency(uuid,uuid,uuid,boolean) TO dashboard_runtime;
