CREATE TABLE workspace_modules (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  module text NOT NULL CHECK (module IN ('projects','tasks')),
  PRIMARY KEY (workspace_id,module)
);
INSERT INTO workspace_modules(workspace_id,module)
SELECT w.id,m.name FROM workspaces w CROSS JOIN (VALUES ('projects'),('tasks')) m(name);
GRANT SELECT ON workspace_modules TO dashboard_runtime;
CREATE FUNCTION workspace_module_enabled(target uuid, feature text) RETURNS boolean
LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM workspace_modules WHERE workspace_id=target AND module='projects')
 AND EXISTS(SELECT 1 FROM workspace_modules WHERE workspace_id=target AND module=feature)
$$;
CREATE POLICY project_module ON projects AS RESTRICTIVE
USING (workspace_module_enabled(workspace_id,'projects'));
CREATE POLICY task_module ON tasks AS RESTRICTIVE
USING (workspace_module_enabled(workspace_id,'tasks'));
