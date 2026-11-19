ALTER TABLE workspace_modules DROP CONSTRAINT workspace_modules_module_check,
  ADD CHECK (module IN ('projects','tasks','calendar'));
ALTER TABLE create_requests DROP CONSTRAINT create_requests_operation_check,
  ADD CHECK (operation IN ('project','task','calendar_event'));

CREATE TABLE calendar_events (
  workspace_id uuid NOT NULL, project_id uuid NOT NULL, id uuid NOT NULL,
  organizer_id uuid NOT NULL, title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 160),
  event_day date NOT NULL,
  PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,project_id,id),
  FOREIGN KEY(workspace_id,project_id) REFERENCES projects,
  FOREIGN KEY(workspace_id,organizer_id) REFERENCES memberships
);
CREATE INDEX calendar_events_by_day ON calendar_events(workspace_id,event_day,id);
CREATE TABLE calendar_invitations (
  workspace_id uuid NOT NULL, project_id uuid NOT NULL, event_id uuid NOT NULL, user_id uuid NOT NULL,
  response text NOT NULL DEFAULT 'pending' CHECK(response IN ('pending','accepted','declined','tentative')),
  version integer NOT NULL DEFAULT 1 CHECK(version > 0),
  PRIMARY KEY(workspace_id,event_id,user_id),
  FOREIGN KEY(workspace_id,project_id,event_id) REFERENCES calendar_events(workspace_id,project_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,project_id,user_id) REFERENCES project_members ON DELETE CASCADE
);
CREATE INDEX calendar_invitations_by_user ON calendar_invitations(workspace_id,user_id,event_id);
ALTER TABLE calendar_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_events FORCE ROW LEVEL SECURITY;
ALTER TABLE calendar_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY calendar_context ON calendar_events AS RESTRICTIVE USING
  (permitted_workspace(workspace_id) AND workspace_module_enabled(workspace_id,'calendar'));
CREATE POLICY invitation_context ON calendar_invitations AS RESTRICTIVE USING
  (permitted_workspace(workspace_id) AND workspace_module_enabled(workspace_id,'calendar'));
CREATE POLICY invited_events ON calendar_events FOR SELECT USING (
  EXISTS (SELECT FROM calendar_invitations i WHERE i.workspace_id=calendar_events.workspace_id
    AND i.event_id=calendar_events.id AND i.user_id=app_user_id())
);
CREATE POLICY organize_event ON calendar_events FOR INSERT WITH CHECK (
  organizer_id=app_user_id() AND project_manager(workspace_id,project_id)
);
CREATE POLICY personal_invitation ON calendar_invitations FOR SELECT USING (user_id=app_user_id());
CREATE POLICY invite_team ON calendar_invitations FOR INSERT WITH CHECK (
  project_manager(workspace_id,project_id) AND active_workspace_member(user_id,workspace_id)
  AND EXISTS (SELECT FROM identities i WHERE i.id=calendar_invitations.user_id AND i.enabled)
);
CREATE POLICY respond_to_invitation ON calendar_invitations FOR UPDATE USING (user_id=app_user_id())
  WITH CHECK(user_id=app_user_id());
GRANT SELECT,INSERT ON calendar_events TO dashboard_runtime;
GRANT SELECT,INSERT(workspace_id,project_id,event_id,user_id),UPDATE(response,version) ON calendar_invitations TO dashboard_runtime;
