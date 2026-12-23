ALTER TABLE create_requests DROP CONSTRAINT create_requests_operation_check,
  ADD CHECK (operation IN ('project','task','calendar_event','note','task_link'));

CREATE VIEW visible_task_link_targets WITH (security_invoker=true, security_barrier=true) AS
SELECT workspace_id,id,'note'::text AS kind,title,NULL::uuid AS folder_id,NULL::uuid AS page_id
FROM visible_note_pages WHERE NOT archived
UNION ALL
SELECT workspace_id,id,'event',title,NULL,NULL FROM calendar_entries
UNION ALL
SELECT a.workspace_id,a.id,'file',a.filename,a.folder_id,a.page_id FROM note_attachments a
WHERE a.ready AND a.trashed_at IS NULL AND storage_enabled(a.workspace_id) AND (
  (a.folder_id IS NOT NULL AND can_access_folder(a.workspace_id,a.folder_id,false)) OR
  EXISTS (SELECT FROM visible_note_pages p WHERE p.workspace_id=a.workspace_id AND p.id=a.page_id AND NOT p.archived)
);
GRANT SELECT ON visible_task_link_targets TO dashboard_runtime;

CREATE TABLE task_links (
  workspace_id uuid NOT NULL, task_id uuid NOT NULL, id uuid NOT NULL,
  note_id uuid, event_id uuid, file_id uuid,
  kind text GENERATED ALWAYS AS (CASE WHEN note_id IS NOT NULL THEN 'note' WHEN event_id IS NOT NULL THEN 'event' ELSE 'file' END) STORED,
  resource_id uuid GENERATED ALWAYS AS (coalesce(note_id,event_id,file_id)) STORED,
  CHECK(num_nonnulls(note_id,event_id,file_id)=1),
  PRIMARY KEY(workspace_id,task_id,id), UNIQUE(workspace_id,task_id,kind,resource_id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,note_id) REFERENCES note_pages ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,event_id) REFERENCES calendar_events ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,file_id) REFERENCES note_attachments ON DELETE CASCADE
);
CREATE INDEX task_links_note ON task_links(workspace_id,note_id) WHERE note_id IS NOT NULL;
CREATE INDEX task_links_event ON task_links(workspace_id,event_id) WHERE event_id IS NOT NULL;
CREATE INDEX task_links_file ON task_links(workspace_id,file_id) WHERE file_id IS NOT NULL;
ALTER TABLE task_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_links FORCE ROW LEVEL SECURITY;
CREATE POLICY task_link_context ON task_links AS RESTRICTIVE USING (
  EXISTS (SELECT FROM tasks t WHERE t.workspace_id=task_links.workspace_id AND t.id=task_links.task_id) AND
  EXISTS (SELECT FROM visible_task_link_targets r WHERE r.workspace_id=task_links.workspace_id
    AND r.kind=CASE WHEN note_id IS NOT NULL THEN 'note' WHEN event_id IS NOT NULL THEN 'event' ELSE 'file' END
    AND r.id=coalesce(note_id,event_id,file_id))
);
CREATE POLICY read_task_links ON task_links FOR SELECT USING (true);
CREATE POLICY insert_task_links ON task_links FOR INSERT WITH CHECK (
  EXISTS (SELECT FROM tasks t WHERE t.workspace_id=task_links.workspace_id AND t.id=task_links.task_id
    AND (NOT t.shared OR t.assignee_id=app_user_id()))
);
CREATE POLICY delete_task_links ON task_links FOR DELETE USING (
  EXISTS (SELECT FROM tasks t WHERE t.workspace_id=task_links.workspace_id AND t.id=task_links.task_id
    AND (NOT t.shared OR t.assignee_id=app_user_id()))
);
GRANT SELECT,INSERT(workspace_id,task_id,id,note_id,event_id,file_id),DELETE ON task_links TO dashboard_runtime;
