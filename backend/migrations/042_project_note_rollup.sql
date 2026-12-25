-- The view exposes the project relation only for notes the caller can already read.
CREATE VIEW visible_project_notes WITH (security_barrier=true) AS
SELECT s.workspace_id,s.project_id,p.id
FROM note_sharing s
JOIN visible_note_pages p ON p.workspace_id=s.workspace_id AND p.id=s.page_id
WHERE s.scope='project' AND NOT p.archived
  AND workspace_module_enabled(s.workspace_id,'projects');

GRANT SELECT ON visible_project_notes TO dashboard_runtime;
