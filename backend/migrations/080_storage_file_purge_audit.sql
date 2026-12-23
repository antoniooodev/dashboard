CREATE TABLE storage_file_purge_events (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  file_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('notes','tasks','storage')),
  bytes_removed integer NOT NULL CHECK (bytes_removed>0),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships
);
CREATE INDEX storage_file_purge_events_recent ON storage_file_purge_events(workspace_id,occurred_at DESC);

ALTER TABLE storage_file_purge_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_file_purge_events FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_reads_storage_file_purge_events ON storage_file_purge_events
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_storage_file_purge_events ON storage_file_purge_events
  FOR INSERT TO dashboard_runtime WITH CHECK (
    public.permitted_workspace(workspace_id) AND actor_id=public.app_user_id()
  );
GRANT INSERT(workspace_id,file_id,actor_id,source,bytes_removed) ON storage_file_purge_events TO dashboard_runtime;
