ALTER TABLE storage_folders ADD COLUMN classification text NOT NULL DEFAULT 'internal'
  CHECK (classification IN ('internal','confidential','restricted'));
ALTER TABLE storage_folder_events ADD COLUMN classification text NOT NULL DEFAULT 'internal'
  CHECK (classification IN ('internal','confidential','restricted'));
GRANT UPDATE(classification) ON storage_folders TO dashboard_runtime;

CREATE FUNCTION record_storage_folder_classification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  SELECT f.classification INTO NEW.classification FROM public.storage_folders f
    WHERE (f.workspace_id,f.id)=(NEW.workspace_id,NEW.folder_id);
  RETURN NEW;
END $$;

CREATE TRIGGER record_storage_folder_classification BEFORE INSERT ON storage_folder_events
FOR EACH ROW EXECUTE FUNCTION record_storage_folder_classification();

CREATE OR REPLACE FUNCTION can_issue_storage_external_link(target uuid, folder uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND public.storage_enabled(target)
    AND EXISTS (SELECT FROM public.workspace_external_storage p WHERE p.workspace_id=target)
    AND EXISTS (SELECT FROM public.storage_folders f WHERE f.workspace_id=target
      AND f.id=folder AND f.owner_id=public.app_user_id() AND f.scope IN ('workspace','project')
      AND f.classification='internal');
$$;

CREATE FUNCTION clear_restricted_storage_index() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.note_attachments SET search_document=NULL
  WHERE workspace_id=NEW.workspace_id AND folder_id=NEW.id AND search_document IS NOT NULL;
  RETURN NEW;
END $$;

CREATE TRIGGER clear_restricted_storage_index AFTER UPDATE OF classification ON storage_folders
FOR EACH ROW WHEN (OLD.classification<>NEW.classification AND NEW.classification='restricted')
EXECUTE FUNCTION clear_restricted_storage_index();

CREATE FUNCTION restrict_storage_index_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.search_document IS NOT NULL AND EXISTS (SELECT FROM public.storage_folders f
    WHERE (f.workspace_id,f.id)=(NEW.workspace_id,NEW.folder_id) AND f.classification='restricted') THEN
    NEW.search_document := NULL;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER restrict_storage_index_write BEFORE INSERT OR UPDATE OF search_document ON note_attachments
FOR EACH ROW WHEN (NEW.folder_id IS NOT NULL AND NEW.search_document IS NOT NULL)
EXECUTE FUNCTION restrict_storage_index_write();

REVOKE ALL ON FUNCTION record_storage_folder_classification(),
  clear_restricted_storage_index(),restrict_storage_index_write() FROM PUBLIC;
