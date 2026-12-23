-- Records when the current content of a file replaced an earlier version.
-- A file that was never replaced keeps no value and uses its upload time.
ALTER TABLE note_attachments ADD COLUMN replaced_at timestamptz;
UPDATE note_attachments a SET replaced_at=v.at FROM (
  SELECT workspace_id,version_of,max(trashed_at) AS at FROM note_attachments
  WHERE version_of IS NOT NULL GROUP BY workspace_id,version_of
) v WHERE (a.workspace_id,a.id)=(v.workspace_id,v.version_of);
GRANT UPDATE(replaced_at) ON note_attachments TO dashboard_runtime;
