ALTER TABLE create_requests DROP CONSTRAINT create_requests_operation_check,
  ADD CHECK (operation IN ('project','task','calendar_event','note','task_link','task_comment','expense','meeting','note_comment'));

CREATE TABLE note_comments (
  workspace_id uuid NOT NULL,
  page_id uuid NOT NULL,
  id uuid NOT NULL,
  author_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,page_id,id),
  FOREIGN KEY (workspace_id,page_id) REFERENCES note_pages,
  FOREIGN KEY (workspace_id,author_id) REFERENCES memberships
);
CREATE INDEX note_comments_recent ON note_comments(workspace_id,page_id,created_at DESC,id DESC);

ALTER TABLE note_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_comments FORCE ROW LEVEL SECURITY;
CREATE POLICY visible_note_comments ON note_comments FOR SELECT TO dashboard_runtime USING (
  EXISTS (SELECT FROM visible_note_pages p WHERE p.workspace_id=note_comments.workspace_id AND p.id=note_comments.page_id AND NOT p.archived)
);
CREATE POLICY create_note_comments ON note_comments FOR INSERT TO dashboard_runtime WITH CHECK (
  author_id=app_user_id()
  AND EXISTS (SELECT FROM visible_note_pages p WHERE p.workspace_id=note_comments.workspace_id AND p.id=note_comments.page_id AND NOT p.archived)
);
GRANT SELECT, INSERT ON note_comments TO dashboard_runtime;
