ALTER TABLE note_attachments ADD COLUMN shared_with_page boolean NOT NULL DEFAULT false, ADD COLUMN sharing_revision integer NOT NULL DEFAULT 0;
GRANT UPDATE(shared_with_page,sharing_revision) ON note_attachments TO dashboard_runtime;
CREATE POLICY read_shared_attachment ON note_attachments FOR SELECT USING (
 permitted_workspace(workspace_id) AND shared_with_page AND ready AND trashed_at IS NULL AND
 EXISTS(SELECT FROM workspace_modules m WHERE m.workspace_id=note_attachments.workspace_id AND m.module='storage') AND
 EXISTS(SELECT FROM visible_note_pages p WHERE p.workspace_id=note_attachments.workspace_id AND p.id=note_attachments.page_id AND NOT p.archived)
);
CREATE TABLE attachment_access_events(
 workspace_id uuid NOT NULL,page_id uuid NOT NULL,file_id uuid NOT NULL,actor_id uuid NOT NULL,shared boolean NOT NULL,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 FOREIGN KEY(workspace_id,actor_id,page_id) REFERENCES note_pages(workspace_id,owner_id,id)
);
ALTER TABLE attachment_access_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE attachment_access_events FORCE ROW LEVEL SECURITY;
CREATE POLICY log_attachment_access ON attachment_access_events FOR INSERT WITH CHECK(permitted_workspace(workspace_id) AND actor_id=app_user_id() AND notes_enabled(workspace_id));
GRANT INSERT ON attachment_access_events TO dashboard_runtime;
