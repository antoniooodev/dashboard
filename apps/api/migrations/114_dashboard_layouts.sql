CREATE TABLE dashboard_layouts (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  widgets text[] NOT NULL CHECK (
    cardinality(widgets)<=5
    AND widgets <@ ARRAY['activity','events','tasks','deadlines','projects']::text[]
  ),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships
);

ALTER TABLE dashboard_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_layouts FORCE ROW LEVEL SECURITY;
CREATE POLICY own_dashboard_layout ON dashboard_layouts TO dashboard_runtime
  USING (user_id=app_user_id() AND permitted_workspace(workspace_id));
GRANT SELECT, INSERT ON dashboard_layouts TO dashboard_runtime;
GRANT UPDATE(widgets,revision) ON dashboard_layouts TO dashboard_runtime;
