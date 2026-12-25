CREATE TABLE workspace_storage_managers(
 workspace_id uuid NOT NULL,user_id uuid NOT NULL,PRIMARY KEY(workspace_id,user_id),
 FOREIGN KEY(workspace_id,user_id) REFERENCES memberships
);
ALTER TABLE workspace_storage_managers ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_storage_managers FORCE ROW LEVEL SECURITY;
CREATE POLICY storage_delegation ON workspace_storage_managers FOR SELECT USING(permitted_workspace(workspace_id) AND user_id=app_user_id());
GRANT SELECT ON workspace_storage_managers TO dashboard_runtime;

CREATE FUNCTION attachment_capacity(target uuid, additional integer) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT additional BETWEEN 1 AND 2097152 AND public.permitted_workspace(target) AND EXISTS(
 SELECT FROM public.workspace_storage_policies p WHERE p.workspace_id=target AND public.attachment_bytes_used(target)+additional<=p.quota_bytes
 )
$$;
CREATE FUNCTION managed_attachment_usage(target uuid) RETURNS TABLE(used_bytes bigint,quota_bytes bigint)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.attachment_bytes_used(target),p.quota_bytes FROM public.workspace_storage_policies p
 WHERE p.workspace_id=target AND public.permitted_workspace(target) AND EXISTS(
 SELECT FROM public.workspace_storage_managers m WHERE m.workspace_id=target AND m.user_id=public.app_user_id()
 ) AND EXISTS(SELECT FROM public.workspace_modules m WHERE m.workspace_id=target AND m.module='storage')
$$;
CREATE POLICY read_quota_for_reservation ON workspace_storage_policies FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY read_storage_delegation_for_usage ON workspace_storage_managers FOR SELECT TO CURRENT_USER USING(true);
REVOKE ALL ON FUNCTION attachment_bytes_used(uuid) FROM dashboard_runtime;
REVOKE ALL ON FUNCTION attachment_capacity(uuid,integer),managed_attachment_usage(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attachment_capacity(uuid,integer),managed_attachment_usage(uuid) TO dashboard_runtime;
