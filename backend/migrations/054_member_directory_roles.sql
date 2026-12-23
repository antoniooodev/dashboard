CREATE TABLE workspace_admin_roles (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE workspace_admin_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_admin_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_workspace_admin_roles ON workspace_admin_roles TO CURRENT_USER USING (true);

CREATE VIEW workspace_member_directory_admins WITH (security_barrier=true) AS
  SELECT workspace_id,user_id FROM workspace_admin_roles
  WHERE permitted_workspace(workspace_id) AND can_read_workspace_members(workspace_id);
GRANT SELECT ON workspace_member_directory_admins TO dashboard_runtime;

CREATE OR REPLACE VIEW workspace_member_directory WITH (security_invoker=true,security_barrier=true) AS
SELECT m.workspace_id,m.user_id AS id,i.name,m.active,m.status_revision,
  membership_status(m.active,m.revoked_at IS NOT NULL) AS status,
  CASE WHEN a.user_id IS NULL THEN 'user' ELSE 'admin' END AS role
FROM memberships m JOIN identities i ON i.id=m.user_id
LEFT JOIN workspace_member_directory_admins a USING (workspace_id,user_id)
WHERE can_read_workspace_members(m.workspace_id);

CREATE OR REPLACE FUNCTION can_change_membership_status(target uuid, member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target)
    AND public.can_read_workspace_members(target)
    AND EXISTS (SELECT FROM public.workspace_membership_lifecycle_grants g
      WHERE g.workspace_id=target AND g.operator_id=public.app_user_id() AND g.member_id=member
        AND (g.expires_at IS NULL OR g.expires_at>now()))
    AND NOT EXISTS (SELECT FROM public.workspace_admin_roles a
      WHERE a.workspace_id=target AND a.user_id=member)
    AND NOT EXISTS (SELECT FROM public.workspace_membership_lifecycle_grants g
      WHERE g.workspace_id=target AND g.operator_id=member)
    AND NOT EXISTS (SELECT FROM public.workspace_member_directory_readers r
      WHERE r.workspace_id=target AND r.user_id=member)
    AND NOT EXISTS (SELECT FROM public.workspace_team_managers t
      WHERE t.workspace_id=target AND t.user_id=member)
    AND NOT EXISTS (SELECT FROM public.workspace_storage_managers s
      WHERE s.workspace_id=target AND s.user_id=member)
    AND NOT EXISTS (SELECT FROM public.workspace_membership_audit_readers a
      WHERE a.workspace_id=target AND a.user_id=member)
    AND NOT EXISTS (SELECT FROM public.workspace_invitation_managers i
      WHERE i.workspace_id=target AND i.user_id=member)
$$;
