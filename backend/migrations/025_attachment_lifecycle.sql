CREATE TABLE workspace_storage_policies (
 workspace_id uuid PRIMARY KEY REFERENCES workspaces, quota_bytes bigint NOT NULL CHECK(quota_bytes>0),
 retention_days integer CHECK(retention_days BETWEEN 0 AND 36500), deletion_hold boolean NOT NULL DEFAULT false
);
ALTER TABLE workspace_storage_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_storage_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY read_storage_policy ON workspace_storage_policies FOR SELECT USING(permitted_workspace(workspace_id));
GRANT SELECT ON workspace_storage_policies TO dashboard_runtime;
ALTER TABLE note_attachments ADD COLUMN trashed_at timestamptz;
GRANT UPDATE(trashed_at) ON note_attachments TO dashboard_runtime;
