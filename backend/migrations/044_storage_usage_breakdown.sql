CREATE FUNCTION managed_storage_quota(target uuid) RETURNS TABLE(workspace_id uuid,quota_bytes bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT p.workspace_id,p.quota_bytes FROM public.workspace_storage_policies p
 WHERE p.workspace_id=target AND public.permitted_workspace(target) AND EXISTS(
  SELECT FROM public.workspace_storage_managers m WHERE m.workspace_id=target AND m.user_id=public.app_user_id()
 ) AND EXISTS(SELECT FROM public.workspace_modules m WHERE m.workspace_id=target AND m.module='storage')
$$;
REVOKE ALL ON FUNCTION managed_storage_quota(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION managed_attachment_usage(target uuid) RETURNS TABLE(used_bytes bigint,quota_bytes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.attachment_bytes_used(q.workspace_id),q.quota_bytes FROM public.managed_storage_quota(target) q
$$;

CREATE FUNCTION managed_attachment_usage_details(target uuid) RETURNS TABLE(used_bytes bigint,quota_bytes bigint,categories jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT totals.used_bytes,q.quota_bytes,totals.categories
 FROM public.managed_storage_quota(target) q
 CROSS JOIN LATERAL (
  WITH classified AS (
   SELECT CASE WHEN a.page_id IS NOT NULL THEN 'notes'
               WHEN a.task_id IS NOT NULL THEN 'tasks' ELSE 'library' END AS category,
    a.size_bytes,a.ready,a.trashed_at
   FROM public.note_attachments a WHERE a.workspace_id=q.workspace_id
  ), breakdown AS (
   SELECT category,sum(size_bytes) AS used_bytes,
    sum(size_bytes) FILTER(WHERE ready AND trashed_at IS NULL) AS active_bytes,
    sum(size_bytes) FILTER(WHERE NOT ready) AS reserved_bytes,
    sum(size_bytes) FILTER(WHERE ready AND trashed_at IS NOT NULL) AS trash_bytes
   FROM classified GROUP BY category
  )
  SELECT coalesce(sum(b.used_bytes),0)::bigint AS used_bytes,
   jsonb_agg(jsonb_build_object(
    'category',kind.category,
    'used_bytes',coalesce(b.used_bytes,0)::text,
    'active_bytes',coalesce(b.active_bytes,0)::text,
    'reserved_bytes',coalesce(b.reserved_bytes,0)::text,
    'trash_bytes',coalesce(b.trash_bytes,0)::text
   ) ORDER BY kind.position) AS categories
  FROM (VALUES ('notes',1),('tasks',2),('library',3)) AS kind(category,position)
  LEFT JOIN breakdown b USING(category)
 ) totals
$$;
REVOKE ALL ON FUNCTION managed_attachment_usage_details(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION managed_attachment_usage_details(uuid) TO dashboard_runtime;
