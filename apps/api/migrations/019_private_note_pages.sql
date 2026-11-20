ALTER TABLE workspace_modules DROP CONSTRAINT workspace_modules_module_check,
  ADD CHECK (module IN ('projects','tasks','calendar','notes'));
ALTER TABLE create_requests DROP CONSTRAINT create_requests_operation_check,
  ADD CHECK (operation IN ('project','task','calendar_event','note'));

CREATE FUNCTION notes_enabled(target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM workspace_modules WHERE workspace_id=target AND module='notes')
$$;

CREATE TABLE note_pages (
  workspace_id uuid NOT NULL, id uuid NOT NULL, owner_id uuid NOT NULL,
  parent_id uuid, title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 160),
  content text NOT NULL CHECK(length(content)<=50000), archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,owner_id,id),
  FOREIGN KEY(workspace_id,owner_id) REFERENCES memberships,
  FOREIGN KEY(workspace_id,owner_id,parent_id) REFERENCES note_pages(workspace_id,owner_id,id),
  CHECK(parent_id IS DISTINCT FROM id)
);
CREATE TABLE note_revisions (
  workspace_id uuid NOT NULL, page_id uuid NOT NULL, version integer NOT NULL,
  owner_id uuid NOT NULL, title text NOT NULL, content text NOT NULL,
  archived boolean NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY(workspace_id,page_id,version),
  FOREIGN KEY(workspace_id,owner_id,page_id) REFERENCES note_pages(workspace_id,owner_id,id)
);
ALTER TABLE note_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_pages FORCE ROW LEVEL SECURITY;
ALTER TABLE note_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY private_pages ON note_pages USING
  (permitted_workspace(workspace_id) AND notes_enabled(workspace_id) AND owner_id=app_user_id());
CREATE POLICY private_revisions ON note_revisions FOR SELECT USING
  (permitted_workspace(workspace_id) AND notes_enabled(workspace_id) AND owner_id=app_user_id());
CREATE POLICY revision_writer ON note_revisions FOR INSERT TO CURRENT_USER WITH CHECK(true);
CREATE FUNCTION append_note_revision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 INSERT INTO public.note_revisions VALUES(NEW.workspace_id,NEW.id,NEW.version,NEW.owner_id,NEW.title,NEW.content,NEW.archived,NEW.updated_at);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION append_note_revision() FROM PUBLIC;
CREATE TRIGGER append_note_revision AFTER INSERT OR UPDATE ON note_pages FOR EACH ROW EXECUTE FUNCTION append_note_revision();
GRANT SELECT ON note_pages,note_revisions TO dashboard_runtime;
GRANT INSERT(workspace_id,id,owner_id,parent_id,title,content),UPDATE(title,content,archived,version,updated_at) ON note_pages TO dashboard_runtime;
