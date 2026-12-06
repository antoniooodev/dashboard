CREATE TABLE draft_templates (
  workspace_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('task','project')),
  id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields)='object' AND octet_length(fields::text)<=20000),
  PRIMARY KEY (workspace_id,owner_id,kind,id),
  FOREIGN KEY (workspace_id,owner_id) REFERENCES memberships
);
CREATE UNIQUE INDEX draft_templates_owner_name ON draft_templates(workspace_id,owner_id,kind,lower(name));

ALTER TABLE draft_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE draft_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY own_draft_templates ON draft_templates TO dashboard_runtime USING (
  owner_id=app_user_id() AND permitted_workspace(workspace_id)
    AND workspace_module_enabled(workspace_id,CASE kind WHEN 'task' THEN 'tasks' ELSE 'projects' END)
);
GRANT SELECT, INSERT, DELETE ON draft_templates TO dashboard_runtime;
