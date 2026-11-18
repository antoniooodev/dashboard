CREATE TABLE create_requests (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('project','task')),
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  resource_id uuid NOT NULL,
  PRIMARY KEY (workspace_id,user_id,operation,request_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships
);
ALTER TABLE create_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE create_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY own_requests ON create_requests USING
  (user_id=app_user_id() AND permitted_workspace(workspace_id));
GRANT SELECT,INSERT ON create_requests TO dashboard_runtime;
