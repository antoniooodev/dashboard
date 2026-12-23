CREATE FUNCTION storage_enabled(target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT FROM workspace_modules JOIN workspace_storage_policies USING(workspace_id)
 WHERE workspace_id=target AND module='storage')
$$;
CREATE TABLE storage_folders(
 workspace_id uuid NOT NULL,id uuid NOT NULL,owner_id uuid NOT NULL,
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
 scope text NOT NULL CHECK(scope IN('personal','workspace','project')),project_id uuid,
 access_mode text NOT NULL CHECK(access_mode IN('read','edit')),revision integer NOT NULL CHECK(revision>0),
 PRIMARY KEY(workspace_id,id),FOREIGN KEY(workspace_id,owner_id) REFERENCES memberships,
 FOREIGN KEY(workspace_id,project_id) REFERENCES projects,
 CHECK((scope='project')=(project_id IS NOT NULL)),CHECK(scope<>'personal' OR access_mode='read')
);
ALTER TABLE storage_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_folders FORCE ROW LEVEL SECURITY;
CREATE POLICY visible_folders ON storage_folders FOR SELECT USING(
 permitted_workspace(workspace_id) AND storage_enabled(workspace_id) AND EXISTS(
 SELECT FROM memberships m JOIN identities i ON i.id=m.user_id WHERE m.workspace_id=storage_folders.workspace_id AND m.user_id=owner_id AND m.active AND i.enabled)
 AND ((scope='personal' AND owner_id=app_user_id()) OR scope='workspace' OR
 (scope='project' AND workspace_module_enabled(workspace_id,'projects') AND EXISTS(
 SELECT FROM project_members pm WHERE pm.workspace_id=storage_folders.workspace_id AND pm.project_id=storage_folders.project_id AND pm.user_id=app_user_id())))
);
CREATE POLICY create_folder ON storage_folders FOR INSERT WITH CHECK(permitted_workspace(workspace_id) AND storage_enabled(workspace_id) AND owner_id=app_user_id() AND
 (scope<>'project' OR EXISTS(SELECT FROM project_members pm WHERE pm.workspace_id=storage_folders.workspace_id AND pm.project_id=storage_folders.project_id AND pm.user_id=app_user_id())));
CREATE POLICY edit_folder ON storage_folders FOR UPDATE USING(permitted_workspace(workspace_id) AND storage_enabled(workspace_id) AND owner_id=app_user_id());
GRANT SELECT,INSERT,UPDATE(name,scope,project_id,access_mode,revision) ON storage_folders TO dashboard_runtime;

CREATE TABLE storage_folder_events(
 workspace_id uuid NOT NULL,folder_id uuid NOT NULL,revision integer NOT NULL,actor_id uuid NOT NULL,
 scope text NOT NULL,access_mode text NOT NULL,project_id uuid,occurred_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,folder_id,revision),FOREIGN KEY(workspace_id,folder_id) REFERENCES storage_folders,
 FOREIGN KEY(workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE storage_folder_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_folder_events FORCE ROW LEVEL SECURITY;
CREATE POLICY append_folder_event ON storage_folder_events FOR INSERT WITH CHECK(permitted_workspace(workspace_id) AND actor_id=app_user_id() AND
 EXISTS(SELECT FROM storage_folders f WHERE f.workspace_id=storage_folder_events.workspace_id AND f.id=folder_id AND f.owner_id=actor_id));
GRANT INSERT ON storage_folder_events TO dashboard_runtime;

ALTER TABLE note_attachments ALTER COLUMN page_id DROP NOT NULL,ADD COLUMN folder_id uuid,
 ADD FOREIGN KEY(workspace_id,folder_id) REFERENCES storage_folders,
 ADD FOREIGN KEY(workspace_id,owner_id) REFERENCES memberships,
 ADD CHECK(num_nonnulls(page_id,folder_id)=1 AND (page_id IS NOT NULL OR NOT shared_with_page));
CREATE INDEX storage_folder_files ON note_attachments(workspace_id,folder_id) WHERE folder_id IS NOT NULL;
ALTER POLICY private_attachments ON note_attachments USING(page_id IS NOT NULL AND permitted_workspace(workspace_id) AND owner_id=app_user_id() AND notes_enabled(workspace_id) AND storage_enabled(workspace_id));
CREATE FUNCTION can_access_folder(w uuid,folder uuid,edit boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT FROM storage_folders f WHERE f.workspace_id=w AND f.id=folder AND (NOT edit OR f.owner_id=app_user_id() OR f.access_mode='edit'))
$$;
CREATE POLICY folder_file_read ON note_attachments FOR SELECT USING(
 folder_id IS NOT NULL AND can_access_folder(workspace_id,folder_id,false) AND
 ((ready AND trashed_at IS NULL) OR (can_access_folder(workspace_id,folder_id,true) AND (ready OR owner_id=app_user_id()))));
CREATE POLICY folder_file_create ON note_attachments FOR INSERT WITH CHECK(owner_id=app_user_id() AND can_access_folder(workspace_id,folder_id,true));
CREATE POLICY folder_file_edit ON note_attachments FOR UPDATE USING(can_access_folder(workspace_id,folder_id,true) AND (ready OR owner_id=app_user_id()));
CREATE POLICY folder_file_delete ON note_attachments FOR DELETE USING(can_access_folder(workspace_id,folder_id,true) AND (ready OR owner_id=app_user_id()));

ALTER TABLE note_attachments ADD COLUMN object_id uuid,
 ADD COLUMN file_revision integer NOT NULL DEFAULT 1 CHECK(file_revision>0),
 ADD COLUMN replacement_for uuid,ADD COLUMN expected_revision integer,
 ADD CHECK((folder_id IS NULL)=(object_id IS NULL)),
 ADD CHECK((replacement_for IS NULL)=(expected_revision IS NULL)),
 ADD CHECK(replacement_for IS NULL OR (folder_id IS NOT NULL AND NOT ready AND replacement_for<>id));
GRANT UPDATE(object_id,file_revision,replacement_for,expected_revision,size_bytes,digest,filename) ON note_attachments TO dashboard_runtime;
