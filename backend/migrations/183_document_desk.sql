-- The desk of Documents: folders inside folders, a trash for them, notes kept in
-- folders, files that move, and the place that each person gives to an icon.
ALTER TABLE storage_folders
  ADD COLUMN parent_id uuid,
  -- The personal folder whose files lie on the desk itself.
  ADD COLUMN desk boolean NOT NULL DEFAULT false,
  ADD COLUMN trashed_at timestamptz,
  ADD COLUMN trashed_by uuid,
  ADD FOREIGN KEY(workspace_id,parent_id) REFERENCES storage_folders,
  ADD FOREIGN KEY(workspace_id,trashed_by) REFERENCES memberships,
  ADD CHECK (parent_id IS DISTINCT FROM id),
  ADD CHECK ((trashed_at IS NULL)=(trashed_by IS NULL)),
  ADD CHECK (NOT desk OR (scope='personal' AND parent_id IS NULL AND trashed_at IS NULL));
CREATE UNIQUE INDEX one_desk_folder ON storage_folders(workspace_id,owner_id) WHERE desk;
CREATE INDEX storage_folder_children ON storage_folders(workspace_id,parent_id) WHERE parent_id IS NOT NULL;
GRANT UPDATE(parent_id) ON storage_folders TO dashboard_runtime;
CREATE POLICY desk_folders ON storage_folders TO CURRENT_USER
  USING (permitted_workspace(workspace_id)) WITH CHECK (permitted_workspace(workspace_id));
ALTER POLICY visible_folders ON storage_folders
  USING (trashed_at IS NULL AND storage_folder_is_visible(workspace_id,owner_id,scope,project_id));

CREATE OR REPLACE FUNCTION can_access_folder(w uuid,folder uuid,edit boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT FROM public.storage_folders f WHERE (f.workspace_id,f.id)=(w,folder) AND f.trashed_at IS NULL
      AND public.storage_folder_is_visible(f.workspace_id,f.owner_id,f.scope,f.project_id)
      AND (NOT edit OR f.owner_id=public.app_user_id() OR f.access_mode='edit')
  )
$$;

CREATE OR REPLACE FUNCTION can_issue_storage_external_link(target uuid, folder uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND public.storage_enabled(target)
    AND EXISTS (SELECT FROM public.workspace_external_storage p WHERE p.workspace_id=target)
    AND EXISTS (SELECT FROM public.storage_folders f WHERE f.workspace_id=target
      AND f.id=folder AND f.owner_id=public.app_user_id() AND f.scope IN ('workspace','project')
      AND f.classification='internal' AND f.trashed_at IS NULL);
$$;

-- A folder inside another is always open to the same people as the one around it.
CREATE FUNCTION place_storage_folder() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE around public.storage_folders%ROWTYPE;
        above integer;
        below integer := 0;
BEGIN
  IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.workspace_id::text,6842));
  SELECT * INTO around FROM public.storage_folders f
    WHERE (f.workspace_id,f.id)=(NEW.workspace_id,NEW.parent_id) AND f.trashed_at IS NULL FOR SHARE;
  IF NOT FOUND OR around.desk THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Unknown parent folder';
  END IF;
  IF (TG_OP='INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id)
    AND public.can_access_folder(NEW.workspace_id,NEW.parent_id,true) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='The parent folder cannot be changed';
  END IF;
  WITH RECURSIVE line(id,parent_id,depth) AS (
    SELECT f.id,f.parent_id,1 FROM public.storage_folders f WHERE (f.workspace_id,f.id)=(NEW.workspace_id,NEW.parent_id)
    UNION ALL SELECT f.id,f.parent_id,l.depth+1 FROM public.storage_folders f JOIN line l ON f.id=l.parent_id
      WHERE f.workspace_id=NEW.workspace_id AND l.depth<32
  ) SELECT CASE WHEN bool_or(id=NEW.id) THEN 1000 ELSE count(*) END INTO above FROM line;
  IF TG_OP='UPDATE' AND NEW.parent_id IS DISTINCT FROM OLD.parent_id AND above<1000 THEN
    WITH RECURSIVE tree(id,depth) AS (
      SELECT NEW.id,0 UNION ALL SELECT f.id,t.depth+1 FROM public.storage_folders f JOIN tree t ON f.parent_id=t.id
        WHERE f.workspace_id=NEW.workspace_id AND t.depth<32
    ) SELECT max(depth) INTO below FROM tree;
  END IF;
  IF above+below>=16 THEN
    RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='The folder does not fit there';
  END IF;
  NEW.scope := around.scope;
  NEW.project_id := around.project_id;
  NEW.access_mode := around.access_mode;
  NEW.classification := around.classification;
  RETURN NEW;
END $$;
CREATE TRIGGER place_storage_folder BEFORE INSERT OR UPDATE OF parent_id,scope,project_id,access_mode,classification
ON storage_folders FOR EACH ROW EXECUTE FUNCTION place_storage_folder();

CREATE FUNCTION share_storage_subfolders() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  WITH changed AS (
    UPDATE public.storage_folders f SET scope=NEW.scope,project_id=NEW.project_id,access_mode=NEW.access_mode,
      classification=NEW.classification,revision=f.revision+1
    WHERE (f.workspace_id,f.parent_id)=(NEW.workspace_id,NEW.id)
    RETURNING f.*
  ) INSERT INTO public.storage_folder_events(workspace_id,folder_id,revision,actor_id,scope,access_mode,project_id)
    SELECT workspace_id,id,revision,public.app_user_id(),scope,access_mode,project_id FROM changed;
  RETURN NULL;
END $$;
CREATE TRIGGER share_storage_subfolders AFTER UPDATE OF scope,project_id,access_mode,classification,parent_id ON storage_folders
FOR EACH ROW WHEN ((OLD.scope,OLD.project_id,OLD.access_mode,OLD.classification)
  IS DISTINCT FROM (NEW.scope,NEW.project_id,NEW.access_mode,NEW.classification))
EXECUTE FUNCTION share_storage_subfolders();

-- A file keeps the storage object that it was uploaded with. When it moves, this
-- column remembers the folder that the name of the object holds.
ALTER TABLE note_attachments ADD COLUMN stored_under uuid,
  ADD CHECK (stored_under IS NULL OR folder_id IS NOT NULL);
GRANT UPDATE(folder_id,stored_under) ON note_attachments TO dashboard_runtime;

CREATE OR REPLACE FUNCTION lock_retained_object(w uuid,file uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE object_key text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(w::text,5321));
  IF public.retained_file_eligible(w) IS NULL THEN RETURN NULL; END IF;
  SELECT CASE WHEN a.task_id IS NOT NULL THEN concat_ws('/',w,'tasks',a.task_id,a.id)
    WHEN a.folder_id IS NOT NULL THEN concat_ws('/',w,'folders',coalesce(a.stored_under,a.folder_id),a.object_id)
    ELSE concat_ws('/',w,a.page_id,a.id) END
  INTO object_key FROM public.note_attachments a
  JOIN public.workspace_storage_policies p ON p.workspace_id=a.workspace_id
  LEFT JOIN public.storage_folders f ON (f.workspace_id,f.id)=(a.workspace_id,a.folder_id)
  WHERE a.workspace_id=w AND a.id=file AND a.expense_id IS NULL AND (
    (a.purging AND a.trashed_at<=clock_timestamp()-public.storage_class_retention(p,f.classification)) OR
    (NOT a.ready AND a.reserved_at<=public.pending_upload_cutoff(w))) FOR UPDATE OF a;
  RETURN object_key;
END $$;

CREATE OR REPLACE FUNCTION resolve_storage_external_link(target uuid,secret_hash text)
RETURNS TABLE(folder_id uuid, object_id uuid, filename text, digest text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public
SET app.user_id='' SET app.workspace_id='' AS $$
DECLARE link public.storage_external_links%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  SELECT l.* INTO link FROM public.storage_external_links l
    WHERE l.workspace_id=target AND l.token_digest=secret_hash AND l.revoked_at IS NULL
      AND l.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM set_config('app.workspace_id',target::text,true),set_config('app.user_id',link.issuer_id::text,true);
  IF public.can_issue_storage_external_link(target,link.folder_id) IS NOT TRUE THEN RETURN; END IF;
  IF NOT EXISTS (
    SELECT FROM public.workspace_external_storage p WHERE p.workspace_id=target
      AND p.generation=link.policy_generation FOR SHARE
  ) THEN RETURN; END IF;
  RETURN QUERY SELECT coalesce(a.stored_under,a.folder_id),a.object_id,a.filename,a.digest FROM public.note_attachments a
    JOIN public.storage_folders f ON (f.workspace_id,f.id)=(a.workspace_id,a.folder_id)
    JOIN public.workspaces w ON w.id=f.workspace_id
    JOIN public.memberships m ON m.workspace_id=w.id AND m.user_id=link.issuer_id
    JOIN public.identities i ON i.id=m.user_id AND i.enabled
    WHERE (a.workspace_id,a.folder_id,a.id)=(target,link.folder_id,link.file_id)
      AND a.ready AND a.trashed_at IS NULL AND NOT a.purging
      AND a.file_revision=link.file_revision AND a.external_share_generation IS NOT DISTINCT FROM link.file_generation
      AND f.revision=link.folder_revision AND f.owner_id=link.issuer_id
      AND m.active AND m.status_revision=link.membership_revision AND w.lifecycle_revision=link.workspace_revision
      AND link.storage_revision=coalesce((SELECT max(c.revision) FROM public.workspace_module_changes c
        WHERE c.workspace_id=target AND c.module='storage'),0)
      AND link.expires_at>clock_timestamp()
    FOR SHARE OF a,f,m,w,i;
END $$;

CREATE OR REPLACE FUNCTION chat_attachment_download(w uuid,thread uuid,message integer,file uuid)
RETURNS TABLE(folder_id uuid,object_id uuid,filename text,digest text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.permitted_workspace(w) IS NOT TRUE OR public.chat_enabled(w) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Attachment unavailable';
  END IF;
  PERFORM public.require_chat_participant(w,thread,public.app_user_id());
  RETURN QUERY SELECT coalesce(a.stored_under,a.folder_id),a.object_id,a.filename,a.digest
    FROM public.chat_message_files r
    JOIN public.chat_messages m ON (m.workspace_id,m.thread_id,m.seq)=(r.workspace_id,r.thread_id,r.message_seq)
    JOIN public.note_attachments a ON (a.workspace_id,a.id,a.folder_id,a.file_revision)=
      (r.workspace_id,r.file_id,r.folder_id,r.file_revision)
    WHERE (r.workspace_id,r.thread_id,r.message_seq,r.file_id)=(w,thread,message,file)
      AND m.moderated_at IS NULL AND a.ready AND a.trashed_at IS NULL AND NOT a.purging AND a.version_of IS NULL
      AND public.can_access_folder(w,r.folder_id,false)
    FOR SHARE OF a,m;
END $$;

-- Messages keep their reference to a moved file. Its links for outsiders end.
CREATE FUNCTION follow_moved_file() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.chat_message_files r SET folder_id=NEW.folder_id
    WHERE (r.workspace_id,r.file_id)=(NEW.workspace_id,NEW.id);
  UPDATE public.storage_external_links l SET revoked_at=clock_timestamp()
    WHERE (l.workspace_id,l.file_id)=(NEW.workspace_id,NEW.id) AND l.revoked_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER follow_moved_file AFTER UPDATE OF folder_id ON note_attachments
FOR EACH ROW WHEN (OLD.folder_id IS NOT NULL AND NEW.folder_id IS DISTINCT FROM OLD.folder_id)
EXECUTE FUNCTION follow_moved_file();

-- The place of a note belongs to its owner. Others see it there only when they
-- can open both the folder and the note.
CREATE TABLE note_folders (
  workspace_id uuid NOT NULL,
  page_id uuid NOT NULL,
  folder_id uuid NOT NULL,
  -- Set when the note was archived together with its folder.
  trashed_at timestamptz,
  PRIMARY KEY(workspace_id,page_id),
  FOREIGN KEY(workspace_id,page_id) REFERENCES note_pages ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,folder_id) REFERENCES storage_folders ON DELETE CASCADE
);
CREATE INDEX note_folder_contents ON note_folders(workspace_id,folder_id);
ALTER TABLE note_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_folders FORCE ROW LEVEL SECURITY;
CREATE POLICY read_note_place ON note_folders FOR SELECT TO dashboard_runtime
  USING (can_access_folder(workspace_id,folder_id,false));
CREATE POLICY own_note_place ON note_folders TO dashboard_runtime
  USING (permitted_workspace(workspace_id) AND EXISTS (SELECT FROM note_pages p
    WHERE (p.workspace_id,p.id,p.owner_id)=(note_folders.workspace_id,page_id,app_user_id())))
  WITH CHECK (can_access_folder(workspace_id,folder_id,true) AND EXISTS (SELECT FROM note_pages p
    WHERE (p.workspace_id,p.id,p.owner_id)=(note_folders.workspace_id,page_id,app_user_id())));
CREATE POLICY control_note_places ON note_folders TO CURRENT_USER USING (true);
GRANT SELECT,DELETE,INSERT(workspace_id,page_id,folder_id),UPDATE(folder_id) ON note_folders TO dashboard_runtime;
CREATE POLICY desk_notes ON note_pages FOR UPDATE TO CURRENT_USER
  USING (owner_id=app_user_id() AND permitted_workspace(workspace_id));

CREATE TABLE desk_positions (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  -- A folder, or the null identifier for the desk itself.
  place uuid NOT NULL,
  positions jsonb NOT NULL CHECK (jsonb_typeof(positions)='object' AND octet_length(positions::text)<=65536),
  PRIMARY KEY(workspace_id,user_id,place),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE desk_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE desk_positions FORCE ROW LEVEL SECURITY;
CREATE POLICY own_desk_positions ON desk_positions TO dashboard_runtime
  USING (user_id=app_user_id() AND permitted_workspace(workspace_id));
CREATE POLICY control_desk_positions ON desk_positions TO CURRENT_USER USING (true);
GRANT SELECT,INSERT,UPDATE,DELETE ON desk_positions TO dashboard_runtime;

CREATE FUNCTION storage_folder_tree(w uuid,root uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH RECURSIVE tree(id) AS (
    SELECT root UNION SELECT f.id FROM public.storage_folders f JOIN tree t ON f.parent_id=t.id WHERE f.workspace_id=w
  ) SELECT id FROM tree
$$;

-- The owner of a folder, or of one around it, sends it to the trash with all it holds.
CREATE FUNCTION trash_storage_folder(w uuid,folder uuid) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        moment timestamptz := clock_timestamp();
        tree uuid[];
BEGIN
  IF public.can_access_folder(w,folder,false) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Unknown folder';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,6842));
  IF NOT EXISTS (
    WITH RECURSIVE line AS (
      SELECT f.id,f.parent_id,f.owner_id FROM public.storage_folders f WHERE (f.workspace_id,f.id)=(w,folder) AND NOT f.desk
      UNION SELECT f.id,f.parent_id,f.owner_id FROM public.storage_folders f JOIN line l ON f.id=l.parent_id WHERE f.workspace_id=w
    ) SELECT FROM line WHERE owner_id=actor
  ) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Only the owner deletes a folder';
  END IF;
  SELECT array_agg(f.id) INTO tree FROM public.storage_folders f
    WHERE f.workspace_id=w AND f.trashed_at IS NULL AND f.id IN (SELECT public.storage_folder_tree(w,folder));
  UPDATE public.note_attachments a SET trashed_at=moment
    WHERE a.workspace_id=w AND a.folder_id=ANY(tree) AND a.ready AND a.trashed_at IS NULL;
  -- Notes of other people go back to their own desks.
  DELETE FROM public.note_folders n WHERE n.workspace_id=w AND n.folder_id=ANY(tree)
    AND NOT EXISTS (SELECT FROM public.note_pages p WHERE (p.workspace_id,p.id,p.owner_id)=(w,n.page_id,actor));
  WITH archived AS (
    UPDATE public.note_pages p SET archived=true,version=p.version+1,updated_at=moment
      WHERE p.workspace_id=w AND p.owner_id=actor AND NOT p.archived
        AND p.id IN (SELECT n.page_id FROM public.note_folders n WHERE n.workspace_id=w AND n.folder_id=ANY(tree))
      RETURNING p.id
  ) UPDATE public.note_folders n SET trashed_at=moment FROM archived WHERE (n.workspace_id,n.page_id)=(w,archived.id);
  UPDATE public.storage_folders f SET trashed_at=moment,trashed_by=actor,revision=f.revision+1
    WHERE f.workspace_id=w AND f.id=ANY(tree);
  RETURN moment;
END $$;

-- Folders that this person deleted and that the workspace still keeps.
CREATE FUNCTION trashed_storage_folders(w uuid)
RETURNS TABLE(id uuid,name text,trashed_at timestamptz,kept_until timestamptz,files integer,notes integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT f.id,f.name,f.trashed_at,f.trashed_at+public.storage_class_retention(p,f.classification),
    (SELECT count(*)::integer FROM public.note_attachments a WHERE a.workspace_id=w AND a.trashed_at=f.trashed_at
      AND a.version_of IS NULL AND NOT a.purging AND a.folder_id IN (SELECT public.storage_folder_tree(w,f.id))),
    (SELECT count(*)::integer FROM public.note_folders n WHERE n.workspace_id=w AND n.trashed_at=f.trashed_at
      AND n.folder_id IN (SELECT public.storage_folder_tree(w,f.id)))
  FROM public.storage_folders f JOIN public.workspace_storage_policies p ON p.workspace_id=f.workspace_id
  LEFT JOIN public.storage_folders around ON (around.workspace_id,around.id)=(f.workspace_id,f.parent_id)
  WHERE f.workspace_id=w AND public.permitted_workspace(w) AND public.storage_enabled(w)
    AND f.trashed_by=public.app_user_id() AND around.trashed_at IS DISTINCT FROM f.trashed_at
    AND f.trashed_at>clock_timestamp()-greatest(public.storage_class_retention(p,f.classification),interval '1 day')
  ORDER BY f.trashed_at DESC,f.id LIMIT 200
$$;

CREATE FUNCTION restore_storage_folder(w uuid,folder uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        moment timestamptz;
        tree uuid[];
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,6842));
  SELECT t.trashed_at INTO moment FROM public.trashed_storage_folders(w) t WHERE t.id=folder;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Unknown folder'; END IF;
  SELECT array_agg(f.id) INTO tree FROM public.storage_folders f
    WHERE f.workspace_id=w AND f.trashed_at=moment AND f.id IN (SELECT public.storage_folder_tree(w,folder));
  -- A folder whose place is gone comes back on the desk. Nobody gains access.
  UPDATE public.storage_folders f SET parent_id=NULL
    WHERE (f.workspace_id,f.id)=(w,folder) AND f.parent_id IS NOT NULL AND public.can_access_folder(w,f.parent_id,true) IS NOT TRUE;
  UPDATE public.storage_folders f SET trashed_at=NULL,trashed_by=NULL,revision=f.revision+1
    WHERE f.workspace_id=w AND f.id=ANY(tree);
  UPDATE public.note_attachments a SET trashed_at=NULL
    WHERE a.workspace_id=w AND a.folder_id=ANY(tree) AND a.trashed_at=moment AND a.version_of IS NULL AND NOT a.purging;
  UPDATE public.note_pages p SET archived=false,version=p.version+1,updated_at=clock_timestamp()
    WHERE p.workspace_id=w AND p.owner_id=actor AND p.archived
      AND p.id IN (SELECT n.page_id FROM public.note_folders n WHERE n.workspace_id=w AND n.folder_id=ANY(tree) AND n.trashed_at=moment);
  UPDATE public.note_folders n SET trashed_at=NULL WHERE n.workspace_id=w AND n.folder_id=ANY(tree) AND n.trashed_at=moment;
END $$;

REVOKE ALL ON FUNCTION place_storage_folder(),share_storage_subfolders(),follow_moved_file(),
  storage_folder_tree(uuid,uuid),trash_storage_folder(uuid,uuid),trashed_storage_folders(uuid),
  restore_storage_folder(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION trash_storage_folder(uuid,uuid),trashed_storage_folders(uuid),
  restore_storage_folder(uuid,uuid) TO dashboard_runtime;

-- Photos and scans up to 10 MB. Other attachments keep the limit of the service.
ALTER TABLE note_attachments DROP CONSTRAINT note_attachments_size_bytes_check,
  ADD CHECK (size_bytes BETWEEN 1 AND CASE WHEN folder_id IS NULL THEN 2097152 ELSE 10485760 END);
