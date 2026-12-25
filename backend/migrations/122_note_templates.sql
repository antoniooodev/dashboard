ALTER TABLE draft_templates DROP CONSTRAINT draft_templates_kind_check;
ALTER TABLE draft_templates ADD CHECK (kind IN ('task','project','note'));

ALTER POLICY own_draft_templates ON draft_templates USING (
  owner_id=app_user_id() AND permitted_workspace(workspace_id)
    AND workspace_module_enabled(workspace_id,CASE kind
      WHEN 'task' THEN 'tasks' WHEN 'project' THEN 'projects' WHEN 'note' THEN 'notes' END)
);
