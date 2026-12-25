ALTER TABLE create_requests DROP CONSTRAINT create_requests_operation_check,
 ADD CHECK (operation IN ('project','task','calendar_event','note','task_link','task_comment'));

CREATE TABLE task_comments (
 workspace_id uuid NOT NULL,task_id uuid NOT NULL,id uuid NOT NULL,author_id uuid NOT NULL,
 body text NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 4000),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(workspace_id,task_id,id),
 FOREIGN KEY(workspace_id,task_id) REFERENCES tasks ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,author_id) REFERENCES memberships
);
CREATE INDEX task_comments_recent ON task_comments(workspace_id,task_id,created_at DESC,id DESC);
ALTER TABLE task_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_comments FORCE ROW LEVEL SECURITY;
CREATE POLICY visible_task_comments ON task_comments USING (
 EXISTS(SELECT FROM tasks t WHERE t.workspace_id=task_comments.workspace_id AND t.id=task_comments.task_id)
) WITH CHECK (
 author_id=app_user_id() AND
 EXISTS(SELECT FROM tasks t WHERE t.workspace_id=task_comments.workspace_id AND t.id=task_comments.task_id)
);
GRANT SELECT,INSERT ON task_comments TO dashboard_runtime;
