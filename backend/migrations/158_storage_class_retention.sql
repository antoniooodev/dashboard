CREATE POLICY maintenance_folder_class_retention ON storage_folders FOR SELECT TO CURRENT_USER USING(true);

ALTER TABLE workspace_storage_policies
  ADD COLUMN internal_retention_days integer CHECK (internal_retention_days BETWEEN 0 AND 36500),
  ADD COLUMN confidential_retention_days integer CHECK (confidential_retention_days BETWEEN 0 AND 36500),
  ADD COLUMN restricted_retention_days integer CHECK (restricted_retention_days BETWEEN 0 AND 36500);

CREATE FUNCTION storage_class_retention(p public.workspace_storage_policies, classification text)
RETURNS interval LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN NOT (p).deletion_hold AND (p).retention_days IS NOT NULL THEN
    make_interval(days=>coalesce(CASE classification
      WHEN 'internal' THEN (p).internal_retention_days
      WHEN 'confidential' THEN (p).confidential_retention_days
      WHEN 'restricted' THEN (p).restricted_retention_days
    END,(p).retention_days))
  END
$$;

-- Lock the policy during manual removal, including the second phase after reservation.
CREATE FUNCTION current_file_retention(w uuid, folder uuid)
RETURNS interval LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.storage_class_retention(p,f.classification)
  FROM public.workspace_storage_policies p
  LEFT JOIN public.storage_folders f ON (f.workspace_id,f.id)=(p.workspace_id,folder)
  WHERE p.workspace_id=w AND public.permitted_workspace(w)
    AND (folder IS NULL OR public.can_access_folder(w,folder,true))
  FOR SHARE OF p
$$;

REVOKE ALL ON FUNCTION storage_class_retention(public.workspace_storage_policies,text),
  current_file_retention(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION storage_class_retention(public.workspace_storage_policies,text),
  current_file_retention(uuid,uuid) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION reserve_retained_file(w uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE selected uuid;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(w::text,5321));
  IF public.retained_file_eligible(w) IS NULL THEN RETURN NULL; END IF;
  SELECT a.id INTO selected FROM public.note_attachments a
  JOIN public.workspace_storage_policies p ON p.workspace_id=a.workspace_id
  LEFT JOIN public.storage_folders f ON (f.workspace_id,f.id)=(a.workspace_id,a.folder_id)
  WHERE a.workspace_id=w AND a.expense_id IS NULL AND (
    (a.ready AND a.trashed_at<=clock_timestamp()-public.storage_class_retention(p,f.classification)) OR
    (NOT a.ready AND a.reserved_at<=public.pending_upload_cutoff(w)))
  ORDER BY coalesce(a.trashed_at,a.reserved_at),a.id LIMIT 1 FOR UPDATE OF a SKIP LOCKED;
  IF selected IS NOT NULL THEN
    UPDATE public.note_attachments SET purging=true WHERE workspace_id=w AND id=selected AND ready;
  END IF;
  RETURN selected;
END $$;

CREATE OR REPLACE FUNCTION lock_retained_object(w uuid,file uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE object_key text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(w::text,5321));
  IF public.retained_file_eligible(w) IS NULL THEN RETURN NULL; END IF;
  SELECT CASE WHEN a.task_id IS NOT NULL THEN concat_ws('/',w,'tasks',a.task_id,a.id)
    WHEN a.folder_id IS NOT NULL THEN concat_ws('/',w,'folders',a.folder_id,a.object_id)
    ELSE concat_ws('/',w,a.page_id,a.id) END
  INTO object_key FROM public.note_attachments a
  JOIN public.workspace_storage_policies p ON p.workspace_id=a.workspace_id
  LEFT JOIN public.storage_folders f ON (f.workspace_id,f.id)=(a.workspace_id,a.folder_id)
  WHERE a.workspace_id=w AND a.id=file AND a.expense_id IS NULL AND (
    (a.purging AND a.trashed_at<=clock_timestamp()-public.storage_class_retention(p,f.classification)) OR
    (NOT a.ready AND a.reserved_at<=public.pending_upload_cutoff(w))) FOR UPDATE OF a;
  RETURN object_key;
END $$;
