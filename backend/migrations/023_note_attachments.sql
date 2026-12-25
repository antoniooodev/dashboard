ALTER TABLE workspace_modules DROP CONSTRAINT workspace_modules_module_check,
 ADD CHECK(module IN ('projects','tasks','calendar','notes','storage'));

CREATE TABLE note_attachments (
 workspace_id uuid NOT NULL, page_id uuid NOT NULL, owner_id uuid NOT NULL, id uuid NOT NULL,
 filename text NOT NULL CHECK(length(filename) BETWEEN 1 AND 120),
 size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 1 AND 2097152), digest text NOT NULL,
 ready boolean NOT NULL DEFAULT false, PRIMARY KEY(workspace_id,id),
 FOREIGN KEY(workspace_id,owner_id,page_id) REFERENCES note_pages(workspace_id,owner_id,id)
);
ALTER TABLE note_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_attachments FORCE ROW LEVEL SECURITY;
CREATE POLICY private_attachments ON note_attachments USING (
 permitted_workspace(workspace_id) AND owner_id=app_user_id() AND notes_enabled(workspace_id) AND
 EXISTS(SELECT FROM workspace_modules m WHERE m.workspace_id=note_attachments.workspace_id AND m.module='storage')
);
GRANT SELECT,INSERT,DELETE,UPDATE(ready) ON note_attachments TO dashboard_runtime;
CREATE POLICY account_workspace_bytes ON note_attachments FOR SELECT TO CURRENT_USER USING(true);
CREATE FUNCTION attachment_bytes_used(target uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT coalesce(sum(size_bytes),0) FROM public.note_attachments WHERE workspace_id=target AND public.permitted_workspace(target)
$$;
REVOKE ALL ON FUNCTION attachment_bytes_used(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attachment_bytes_used(uuid) TO dashboard_runtime;
