ALTER TABLE assignment_events ADD COLUMN notice_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD UNIQUE(workspace_id,notice_id);

CREATE VIEW visible_assignment_notices WITH (security_invoker=true) AS
SELECT t.workspace_id,t.id AS task_id,t.title,e.notice_id,e.assignee_id,e.occurred_at
FROM tasks t
JOIN LATERAL (
  SELECT notice_id,assignee_id,actor_id,occurred_at
  FROM assignment_events
  WHERE workspace_id=t.workspace_id AND task_id=t.id
  ORDER BY version DESC LIMIT 1
) e ON true
WHERE t.shared AND t.assignee_id=app_user_id() AND e.assignee_id=t.assignee_id
  AND e.actor_id<>e.assignee_id;
GRANT SELECT ON visible_assignment_notices TO dashboard_runtime;

CREATE TABLE assignment_notice_reads (
  workspace_id uuid NOT NULL, notice_id uuid NOT NULL, user_id uuid NOT NULL,
  PRIMARY KEY(workspace_id,notice_id,user_id),
  FOREIGN KEY(workspace_id,notice_id) REFERENCES assignment_events(workspace_id,notice_id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE assignment_notice_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE assignment_notice_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY recipient_notice_read ON assignment_notice_reads USING (
  user_id=app_user_id() AND EXISTS (
    SELECT FROM visible_assignment_notices n
    WHERE n.workspace_id=assignment_notice_reads.workspace_id AND n.notice_id=assignment_notice_reads.notice_id
      AND n.assignee_id=assignment_notice_reads.user_id
  )
);
GRANT SELECT,INSERT ON assignment_notice_reads TO dashboard_runtime;
