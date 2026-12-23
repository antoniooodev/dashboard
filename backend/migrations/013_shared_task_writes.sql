CREATE FUNCTION check_shared_task_editor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.shared AND OLD.assignee_id IS DISTINCT FROM app_user_id() THEN
    RAISE EXCEPTION 'Current assignment required' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shared_task_editor BEFORE UPDATE OF title,project_id,due,priority,completed_at,uncompleted_status
  ON tasks FOR EACH ROW EXECUTE FUNCTION check_shared_task_editor();

CREATE INDEX project_member_changes ON project_team_events(workspace_id,project_id,member_id,revision DESC);
