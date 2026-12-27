-- When a person last looked at their tasks. What came later counts as new.
CREATE TABLE task_visits (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,user_id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE task_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_visits FORCE ROW LEVEL SECURITY;
CREATE POLICY own_task_visits ON task_visits TO dashboard_runtime
  USING (user_id=app_user_id() AND permitted_workspace(workspace_id));
GRANT SELECT,INSERT,UPDATE(seen_at) ON task_visits TO dashboard_runtime;
