ALTER TABLE tasks ADD COLUMN estimated_minutes integer CHECK (estimated_minutes BETWEEN 1 AND 600000);
GRANT INSERT(estimated_minutes),UPDATE(estimated_minutes) ON tasks TO dashboard_runtime;
CREATE TRIGGER task_estimate_editor BEFORE UPDATE OF estimated_minutes
  ON tasks FOR EACH ROW EXECUTE FUNCTION check_shared_task_editor();
