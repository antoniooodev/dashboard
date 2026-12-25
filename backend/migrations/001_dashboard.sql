CREATE TABLE identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL,
  subject text NOT NULL,
  name text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  UNIQUE (issuer, subject)
);
CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true
);
CREATE TABLE memberships (
  workspace_id uuid REFERENCES workspaces NOT NULL,
  user_id uuid REFERENCES identities NOT NULL,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE TABLE sessions (
  digest text PRIMARY KEY,
  user_id uuid REFERENCES identities NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE login_flows (
  digest text PRIMARY KEY,
  verifier text NOT NULL,
  nonce text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE projects (
  workspace_id uuid REFERENCES workspaces NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  category text NOT NULL CHECK (length(category) BETWEEN 1 AND 60),
  color text NOT NULL CHECK (color IN ('blue','violet','teal','amber')),
  PRIMARY KEY (workspace_id,id)
);
CREATE TABLE tasks (
  workspace_id uuid NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  due date NOT NULL,
  priority text NOT NULL CHECK (priority IN ('Alta','Media','Bassa')),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,project_id) REFERENCES projects,
  FOREIGN KEY (workspace_id,owner_id) REFERENCES memberships
);
CREATE INDEX tasks_owner_due ON tasks(workspace_id,owner_id,due);
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id',true),'')::uuid $$;
CREATE FUNCTION permitted_workspace(target uuid) RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT target = nullif(current_setting('app.workspace_id',true),'')::uuid AND EXISTS (
 SELECT 1 FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
 JOIN identities i ON i.id=m.user_id
 WHERE m.user_id=app_user_id() AND m.workspace_id=target AND m.active AND w.active AND i.enabled
) $$;
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_projects ON projects USING (permitted_workspace(workspace_id));
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY personal_tasks ON tasks USING (owner_id=app_user_id() AND permitted_workspace(workspace_id));
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO dashboard_runtime;
GRANT SELECT ON identities, workspaces, memberships TO dashboard_runtime;
GRANT SELECT, INSERT, DELETE ON sessions, login_flows TO dashboard_runtime;
GRANT SELECT, INSERT ON projects, tasks TO dashboard_runtime;
GRANT UPDATE (completed_at,version) ON tasks TO dashboard_runtime;
-- Row locks used to serialize reads with session and membership revocation require an update privilege.
GRANT UPDATE (id) ON identities,workspaces TO dashboard_runtime;
GRANT UPDATE (user_id) ON memberships,sessions TO dashboard_runtime;
