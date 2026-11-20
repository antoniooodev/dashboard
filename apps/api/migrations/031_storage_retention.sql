-- A provisioner registers the database login for each tenant and grants only the worker functions.
CREATE TABLE storage_retention_delegations(
 workspace_id uuid NOT NULL REFERENCES workspaces,login_name name NOT NULL,PRIMARY KEY(workspace_id,login_name)
);
CREATE TABLE storage_retention_events(
 event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL REFERENCES workspaces,
 file_id uuid NOT NULL,bytes_removed integer NOT NULL,worker name NOT NULL,occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE POLICY maintenance_file_access ON note_attachments TO CURRENT_USER USING(true);
ALTER TABLE workspace_storage_policies ADD COLUMN pending_retention_hours integer CHECK(pending_retention_hours BETWEEN 1 AND 87600);
ALTER TABLE note_attachments ADD COLUMN reserved_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX pending_upload_retention ON note_attachments(workspace_id,reserved_at,id) WHERE NOT ready;
CREATE INDEX pending_storage_retention ON note_attachments(workspace_id,trashed_at,id) WHERE ready AND trashed_at IS NOT NULL;

CREATE FUNCTION retained_file_eligible(w uuid) RETURNS interval LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT make_interval(days=>p.retention_days) FROM public.workspace_storage_policies p
 JOIN public.workspaces ws ON ws.id=p.workspace_id JOIN public.workspace_modules m ON m.workspace_id=ws.id AND m.module='storage'
 JOIN public.storage_retention_delegations d ON d.workspace_id=ws.id AND d.login_name=session_user
 WHERE ws.id=w AND ws.active AND NOT p.deletion_hold AND p.retention_days IS NOT NULL
 FOR SHARE OF p,ws,m,d
$$;
CREATE POLICY lock_retention_policy ON workspace_storage_policies FOR UPDATE TO CURRENT_USER USING(true);
CREATE FUNCTION pending_upload_cutoff(w uuid) RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT now()-make_interval(hours=>pending_retention_hours) FROM public.workspace_storage_policies WHERE workspace_id=w
$$;
REVOKE ALL ON FUNCTION pending_upload_cutoff(uuid) FROM PUBLIC;
CREATE FUNCTION reserve_retained_file(w uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE age_limit interval; selected uuid;
BEGIN
 age_limit:=public.retained_file_eligible(w);
 IF age_limit IS NULL THEN RETURN NULL; END IF;
 SELECT a.id INTO selected FROM public.note_attachments a WHERE a.workspace_id=w AND (
 (a.ready AND a.trashed_at <= clock_timestamp()-age_limit) OR
 (NOT a.ready AND a.reserved_at<=public.pending_upload_cutoff(w)))
 ORDER BY coalesce(a.trashed_at,a.reserved_at),a.id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF selected IS NOT NULL THEN UPDATE public.note_attachments SET purging=true WHERE workspace_id=w AND id=selected AND ready; END IF;
 RETURN selected;
END $$;
CREATE FUNCTION lock_retained_object(w uuid,file uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE age_limit interval; object_key text;
BEGIN
 age_limit:=public.retained_file_eligible(w);
 IF age_limit IS NULL THEN RETURN NULL; END IF;
 SELECT CASE WHEN a.folder_id IS NULL THEN concat_ws('/',w,a.page_id,a.id) ELSE concat_ws('/',w,'folders',a.folder_id,a.object_id) END
 INTO object_key FROM public.note_attachments a WHERE a.workspace_id=w AND a.id=file AND ((a.purging AND a.trashed_at<=clock_timestamp()-age_limit) OR (NOT a.ready AND a.reserved_at<=public.pending_upload_cutoff(w))) FOR UPDATE;
 RETURN object_key;
END $$;
CREATE FUNCTION finish_retained_object(w uuid,file uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE removed_size integer;
BEGIN
 IF public.lock_retained_object(w,file) IS NULL THEN RETURN false; END IF;
 DELETE FROM public.note_attachments WHERE workspace_id=w AND id=file AND (purging OR NOT ready) RETURNING size_bytes INTO removed_size;
 INSERT INTO public.storage_retention_events(workspace_id,file_id,bytes_removed,worker) VALUES(w,file,removed_size,session_user);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION retained_file_eligible(uuid),reserve_retained_file(uuid),lock_retained_object(uuid,uuid),finish_retained_object(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION current_storage_retention(w uuid) RETURNS interval LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT make_interval(days=>p.retention_days) FROM public.workspace_storage_policies p
 WHERE p.workspace_id=w AND public.permitted_workspace(w) AND NOT p.deletion_hold AND p.retention_days IS NOT NULL
 FOR SHARE OF p
$$;
REVOKE ALL ON FUNCTION current_storage_retention(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION current_storage_retention(uuid) TO dashboard_runtime;
ALTER TABLE storage_retention_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_retention_delegations FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_retention_delegation ON storage_retention_delegations TO CURRENT_USER USING(true);
ALTER TABLE storage_retention_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_retention_events FORCE ROW LEVEL SECURITY;
CREATE POLICY record_retention_event ON storage_retention_events FOR INSERT TO CURRENT_USER WITH CHECK(true);
