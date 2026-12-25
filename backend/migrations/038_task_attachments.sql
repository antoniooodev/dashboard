ALTER TABLE note_attachments
 ADD COLUMN task_id uuid,
 ADD COLUMN shared_with_task boolean NOT NULL DEFAULT false,
 ADD FOREIGN KEY(workspace_id,task_id) REFERENCES tasks,
 DROP CONSTRAINT note_attachments_check1,
 ADD CONSTRAINT attachment_parent CHECK(num_nonnulls(page_id,folder_id,task_id)=1 AND
   (page_id IS NOT NULL OR NOT shared_with_page) AND
   (NOT shared_with_task OR (task_id IS NOT NULL AND ready AND trashed_at IS NULL)));
CREATE INDEX task_attachments_parent ON note_attachments(workspace_id,task_id) WHERE task_id IS NOT NULL;
GRANT UPDATE(shared_with_task) ON note_attachments TO dashboard_runtime;

CREATE FUNCTION can_access_task_attachment(w uuid,task uuid,edit boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT storage_enabled(w) AND EXISTS(SELECT FROM tasks t WHERE t.workspace_id=w AND t.id=task
   AND (NOT edit OR NOT t.shared OR t.assignee_id=app_user_id()))
$$;
CREATE POLICY task_attachment_read ON note_attachments FOR SELECT USING(
 task_id IS NOT NULL AND can_access_task_attachment(workspace_id,task_id,false) AND
 (owner_id=app_user_id() OR (shared_with_task AND EXISTS(
   SELECT FROM memberships m JOIN identities i ON i.id=m.user_id
   WHERE m.workspace_id=note_attachments.workspace_id AND m.user_id=note_attachments.owner_id AND m.active AND i.enabled)))
);
CREATE POLICY task_attachment_create ON note_attachments FOR INSERT WITH CHECK(
 task_id IS NOT NULL AND owner_id=app_user_id() AND can_access_task_attachment(workspace_id,task_id,true) AND NOT shared_with_task
);
CREATE POLICY task_attachment_edit ON note_attachments FOR UPDATE USING(
 task_id IS NOT NULL AND owner_id=app_user_id() AND can_access_task_attachment(workspace_id,task_id,false)
);
CREATE POLICY task_attachment_delete ON note_attachments FOR DELETE USING(
 task_id IS NOT NULL AND owner_id=app_user_id() AND can_access_task_attachment(workspace_id,task_id,false)
);

CREATE TABLE task_attachment_access_events (
 event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,task_id uuid NOT NULL,
 file_id uuid NOT NULL,actor_id uuid NOT NULL,shared boolean NOT NULL,occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(workspace_id,task_id) REFERENCES tasks,
 FOREIGN KEY(workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE task_attachment_access_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_attachment_access_events FORCE ROW LEVEL SECURITY;
CREATE POLICY log_task_attachment_sharing ON task_attachment_access_events FOR INSERT WITH CHECK(
 actor_id=app_user_id() AND can_access_task_attachment(workspace_id,task_id,false)
);
GRANT INSERT ON task_attachment_access_events TO dashboard_runtime;

CREATE OR REPLACE FUNCTION lock_retained_object(w uuid,file uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE age_limit interval; object_key text;
BEGIN
 age_limit:=public.retained_file_eligible(w);
 IF age_limit IS NULL THEN RETURN NULL; END IF;
 SELECT CASE WHEN a.task_id IS NOT NULL THEN concat_ws('/',w,'tasks',a.task_id,a.id)
   WHEN a.folder_id IS NOT NULL THEN concat_ws('/',w,'folders',a.folder_id,a.object_id)
   ELSE concat_ws('/',w,a.page_id,a.id) END
 INTO object_key FROM public.note_attachments a WHERE a.workspace_id=w AND a.id=file AND
 ((a.purging AND a.trashed_at<=clock_timestamp()-age_limit) OR (NOT a.ready AND a.reserved_at<=public.pending_upload_cutoff(w))) FOR UPDATE;
 RETURN object_key;
END $$;
