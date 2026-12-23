CREATE TABLE workspace_member_directory_readers (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);

ALTER TABLE workspace_member_directory_readers ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_member_directory_readers FORCE ROW LEVEL SECURITY;
CREATE POLICY own_member_directory_grant ON workspace_member_directory_readers FOR SELECT USING (
  permitted_workspace(workspace_id) AND user_id=app_user_id()
);
CREATE POLICY provision_member_directory_grant ON workspace_member_directory_readers TO CURRENT_USER USING (true);
GRANT SELECT ON workspace_member_directory_readers TO dashboard_runtime;

CREATE FUNCTION can_read_workspace_members(target uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT FROM workspace_member_directory_readers g
    WHERE g.workspace_id=target AND g.user_id=app_user_id()
      AND (g.expires_at IS NULL OR g.expires_at>now())
  )
$$;
REVOKE ALL ON FUNCTION can_read_workspace_members(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_read_workspace_members(uuid) TO dashboard_runtime;

CREATE VIEW workspace_member_directory WITH (security_invoker=true,security_barrier=true) AS
SELECT m.workspace_id,m.user_id AS id,i.name,m.active
FROM memberships m JOIN identities i ON i.id=m.user_id
WHERE can_read_workspace_members(m.workspace_id);
GRANT SELECT ON workspace_member_directory TO dashboard_runtime;
