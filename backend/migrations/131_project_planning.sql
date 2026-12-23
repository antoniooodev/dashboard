CREATE TABLE project_plans (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  budget_amount numeric CHECK (budget_amount>0 AND budget_amount<1000000000000000000 AND scale(budget_amount)<=4),
  budget_currency text CHECK (budget_currency~'^[A-Z]{3}$'),
  PRIMARY KEY (workspace_id,project_id),
  FOREIGN KEY (workspace_id,project_id) REFERENCES projects ON DELETE CASCADE,
  CHECK ((budget_amount IS NULL)=(budget_currency IS NULL))
);

CREATE TABLE project_resource_allocations (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  minutes integer NOT NULL CHECK (minutes>0),
  starts_on date NOT NULL,
  ends_on date NOT NULL CHECK (ends_on>=starts_on),
  PRIMARY KEY (workspace_id,project_id,user_id),
  FOREIGN KEY (workspace_id,project_id) REFERENCES project_plans ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,project_id,user_id) REFERENCES project_members ON DELETE CASCADE
);

CREATE TABLE project_plan_events (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('budget','allocation')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,project_id,revision),
  FOREIGN KEY (workspace_id,project_id) REFERENCES project_plans ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships
);

ALTER TABLE project_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE project_resource_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_resource_allocations FORCE ROW LEVEL SECURITY;
ALTER TABLE project_plan_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_plan_events FORCE ROW LEVEL SECURITY;

CREATE POLICY project_plans_operations ON project_plans TO CURRENT_USER USING (true);
CREATE POLICY project_allocations_operations ON project_resource_allocations TO CURRENT_USER USING (true);
CREATE POLICY project_plan_events_operations ON project_plan_events TO CURRENT_USER USING (true);
CREATE POLICY project_manager_plan ON project_plans TO dashboard_runtime USING (
  permitted_workspace(workspace_id) AND workspace_module_enabled(workspace_id,'projects')
  AND project_manager(workspace_id,project_id)
);
CREATE POLICY project_manager_allocation ON project_resource_allocations TO dashboard_runtime USING (
  EXISTS (SELECT FROM project_plans p
    WHERE p.workspace_id=project_resource_allocations.workspace_id AND p.project_id=project_resource_allocations.project_id)
);
CREATE POLICY project_manager_plan_audit ON project_plan_events FOR INSERT TO dashboard_runtime WITH CHECK (
  actor_id=app_user_id() AND EXISTS (SELECT FROM project_plans p
    WHERE p.workspace_id=project_plan_events.workspace_id AND p.project_id=project_plan_events.project_id
      AND p.revision=project_plan_events.revision)
);
GRANT SELECT,INSERT,UPDATE ON project_plans TO dashboard_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON project_resource_allocations TO dashboard_runtime;
GRANT INSERT ON project_plan_events TO dashboard_runtime;
