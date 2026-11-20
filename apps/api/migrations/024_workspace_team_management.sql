CREATE TABLE workspace_team_managers(
 workspace_id uuid NOT NULL,user_id uuid NOT NULL,PRIMARY KEY(workspace_id,user_id),
 FOREIGN KEY(workspace_id,user_id) REFERENCES memberships
);
ALTER TABLE workspace_team_managers ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_team_managers FORCE ROW LEVEL SECURITY;
CREATE POLICY own_team_capability ON workspace_team_managers FOR SELECT USING(permitted_workspace(workspace_id) AND user_id=app_user_id());
GRANT SELECT ON workspace_team_managers TO dashboard_runtime;
CREATE FUNCTION manages_workspace_teams(target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT FROM workspace_team_managers WHERE workspace_id=target AND user_id=app_user_id())
$$;
ALTER TABLE workspace_teams ADD COLUMN revision integer NOT NULL DEFAULT 1;
CREATE POLICY manage_teams ON workspace_teams USING(manages_workspace_teams(workspace_id));
CREATE POLICY manage_team_members ON workspace_team_members USING(manages_workspace_teams(workspace_id));
GRANT INSERT,UPDATE(name,revision) ON workspace_teams TO dashboard_runtime;
GRANT INSERT,DELETE ON workspace_team_members TO dashboard_runtime;
CREATE TABLE workspace_team_events (
 workspace_id uuid NOT NULL,team_id uuid NOT NULL,revision integer NOT NULL,actor_id uuid NOT NULL,
 name text NOT NULL,members uuid[] NOT NULL,occurred_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,team_id,revision), FOREIGN KEY(workspace_id,team_id) REFERENCES workspace_teams,
 FOREIGN KEY(workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE workspace_team_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_team_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_team_changes ON workspace_team_events FOR INSERT WITH CHECK(manages_workspace_teams(workspace_id) AND actor_id=app_user_id());
GRANT INSERT ON workspace_team_events TO dashboard_runtime;
