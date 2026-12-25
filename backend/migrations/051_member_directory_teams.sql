-- Directory readers can filter by team without access to team management or shared content.
CREATE POLICY project_directory_teams ON workspace_teams FOR SELECT TO CURRENT_USER
  USING (permitted_workspace(workspace_id) AND can_read_workspace_members(workspace_id));
CREATE POLICY project_directory_team_members ON workspace_team_members FOR SELECT TO CURRENT_USER
  USING (permitted_workspace(workspace_id) AND can_read_workspace_members(workspace_id));

CREATE VIEW workspace_member_directory_teams WITH (security_barrier=true) AS
  SELECT workspace_id,id,name FROM workspace_teams
  WHERE permitted_workspace(workspace_id) AND can_read_workspace_members(workspace_id);
CREATE VIEW workspace_member_directory_team_members WITH (security_barrier=true) AS
  SELECT workspace_id,team_id,user_id FROM workspace_team_members
  WHERE permitted_workspace(workspace_id) AND can_read_workspace_members(workspace_id);
GRANT SELECT ON workspace_member_directory_teams,workspace_member_directory_team_members TO dashboard_runtime;
