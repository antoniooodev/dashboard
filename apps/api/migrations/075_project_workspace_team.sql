ALTER TABLE projects
 ADD COLUMN workspace_team_id uuid,
 ADD CONSTRAINT project_workspace_team FOREIGN KEY(workspace_id,workspace_team_id) REFERENCES workspace_teams(workspace_id,id);

CREATE INDEX project_workspace_team_lookup ON projects(workspace_id,workspace_team_id)
 WHERE workspace_team_id IS NOT NULL;

-- Check the caller's current team visibility when assigning a different team.
CREATE FUNCTION validate_project_workspace_team() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.workspace_team_id IS NOT NULL
    AND (TG_OP='INSERT' OR NEW.workspace_team_id IS DISTINCT FROM OLD.workspace_team_id)
    AND NOT EXISTS(
      SELECT FROM public.workspace_teams
      WHERE workspace_id=NEW.workspace_id AND id=NEW.workspace_team_id
    ) THEN
  RAISE EXCEPTION 'Workspace team unavailable' USING ERRCODE='PT404';
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER validate_project_workspace_team BEFORE INSERT OR UPDATE OF workspace_team_id ON projects
 FOR EACH ROW EXECUTE FUNCTION validate_project_workspace_team();

DROP TRIGGER advance_project_details_version ON projects;
CREATE TRIGGER advance_project_details_version
 BEFORE UPDATE OF code,name,category,color,description,status,starts_on,ends_on,workspace_team_id ON projects
 FOR EACH ROW EXECUTE FUNCTION advance_project_details_version();
GRANT UPDATE(workspace_team_id) ON projects TO dashboard_runtime;
