CREATE FUNCTION storage_folder_is_visible(
  w uuid,owner_id uuid,folder_scope text,project_id uuid
) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(w) AND public.storage_enabled(w)
    AND EXISTS (
      SELECT FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
      WHERE m.workspace_id=w AND m.user_id=storage_folder_is_visible.owner_id AND m.active AND i.enabled
    )
    AND (
      (folder_scope='personal' AND owner_id=public.app_user_id()) OR folder_scope='workspace'
      OR (folder_scope='project' AND public.workspace_module_enabled(w,'projects') AND EXISTS (
        SELECT FROM public.project_members p
        WHERE (p.workspace_id,p.project_id,p.user_id)=(w,storage_folder_is_visible.project_id,public.app_user_id())
      ))
    )
$$;

REVOKE ALL ON FUNCTION storage_folder_is_visible(uuid,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION storage_folder_is_visible(uuid,uuid,text,uuid) TO dashboard_runtime;

ALTER POLICY visible_folders ON storage_folders
  USING (storage_folder_is_visible(workspace_id,owner_id,scope,project_id));

CREATE OR REPLACE FUNCTION can_access_folder(w uuid,folder uuid,edit boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT FROM public.storage_folders f WHERE (f.workspace_id,f.id)=(w,folder)
      AND public.storage_folder_is_visible(f.workspace_id,f.owner_id,f.scope,f.project_id)
      AND (NOT edit OR f.owner_id=public.app_user_id() OR f.access_mode='edit')
  )
$$;
