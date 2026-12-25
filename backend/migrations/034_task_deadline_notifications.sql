ALTER TABLE profile_preferences ADD COLUMN task_deadline_notices boolean NOT NULL DEFAULT true;
GRANT UPDATE(task_deadline_notices) ON profile_preferences TO dashboard_runtime;

ALTER TABLE tasks
  ADD COLUMN deadline_notice_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN deadline_notice_changed_at timestamptz,
  ADD UNIQUE(workspace_id,deadline_notice_id);

CREATE FUNCTION refresh_task_deadline_notice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.deadline_notice_id := gen_random_uuid();
  NEW.deadline_notice_changed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER refresh_task_deadline_notice
  BEFORE UPDATE OF due,shared,assignee_id ON tasks FOR EACH ROW
  WHEN (OLD.due IS DISTINCT FROM NEW.due OR
    (CASE WHEN OLD.shared THEN OLD.assignee_id ELSE OLD.owner_id END) IS DISTINCT FROM
    (CASE WHEN NEW.shared THEN NEW.assignee_id ELSE NEW.owner_id END))
  EXECUTE FUNCTION refresh_task_deadline_notice();

-- The workspace transaction sets the time zone from the current recipient's profile.
CREATE VIEW visible_task_deadline_notices WITH (security_invoker=true) AS
SELECT t.workspace_id,t.id AS task_id,t.deadline_notice_id AS notice_id,t.title,t.due,
  CASE WHEN t.due<current_date THEN 'overdue' ELSE 'due' END AS kind,
  greatest(t.due::timestamptz,t.created_at,t.deadline_notice_changed_at) AS occurred_at
FROM tasks t
WHERE ((NOT t.shared AND t.owner_id=app_user_id()) OR (t.shared AND t.assignee_id=app_user_id()))
  AND t.completed_at IS NULL AND t.uncompleted_status<>'cancelled'
  AND t.due<=current_date
  AND coalesce((SELECT task_deadline_notices FROM profile_preferences WHERE user_id=app_user_id()),true);
GRANT SELECT ON visible_task_deadline_notices TO dashboard_runtime;

CREATE TABLE task_deadline_reads (
  workspace_id uuid NOT NULL, task_id uuid NOT NULL, notice_id uuid NOT NULL, user_id uuid NOT NULL,
  PRIMARY KEY(workspace_id,notice_id,user_id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
CREATE INDEX task_deadline_reads_task ON task_deadline_reads(workspace_id,task_id);
ALTER TABLE task_deadline_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_deadline_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY recipient_deadline_read ON task_deadline_reads USING (
  user_id=app_user_id() AND EXISTS (
    SELECT FROM visible_task_deadline_notices n
    WHERE n.workspace_id=task_deadline_reads.workspace_id AND n.task_id=task_deadline_reads.task_id
      AND n.notice_id=task_deadline_reads.notice_id
  )
);
GRANT SELECT,INSERT ON task_deadline_reads TO dashboard_runtime;
