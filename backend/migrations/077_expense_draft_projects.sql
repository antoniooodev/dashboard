ALTER TABLE expense_drafts
  ADD COLUMN project_id uuid,
  ADD CONSTRAINT expense_draft_project
    FOREIGN KEY (workspace_id,project_id) REFERENCES projects(workspace_id,id);

CREATE INDEX expense_draft_project_recent
  ON expense_drafts(workspace_id,owner_id,project_id,created_at DESC,id DESC)
  WHERE project_id IS NOT NULL;

CREATE FUNCTION validate_expense_draft_project() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE affected_project uuid := NEW.project_id;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.project_id IS NOT DISTINCT FROM OLD.project_id THEN
      RETURN NEW;
    END IF;
    affected_project := coalesce(NEW.project_id,OLD.project_id);
  END IF;
  IF affected_project IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.projects
    WHERE workspace_id=NEW.workspace_id AND id=affected_project
  ) THEN
    RAISE EXCEPTION 'Expense project unavailable' USING ERRCODE='PT400';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validate_expense_draft_project
  BEFORE INSERT OR UPDATE OF project_id ON expense_drafts
  FOR EACH ROW EXECUTE FUNCTION validate_expense_draft_project();

GRANT INSERT (project_id),UPDATE (project_id) ON expense_drafts TO dashboard_runtime;
