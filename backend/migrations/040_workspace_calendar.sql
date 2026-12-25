CREATE TABLE workspace_calendar_publishers (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY(workspace_id,user_id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE workspace_calendar_publishers ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_calendar_publishers FORCE ROW LEVEL SECURITY;
CREATE POLICY own_workspace_calendar_grant ON workspace_calendar_publishers FOR SELECT USING (
  permitted_workspace(workspace_id) AND user_id=app_user_id()
);
CREATE POLICY provision_workspace_calendar_grant ON workspace_calendar_publishers TO CURRENT_USER USING (true);
GRANT SELECT ON workspace_calendar_publishers TO dashboard_runtime;

CREATE FUNCTION can_publish_workspace_event(target uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT workspace_module_enabled(target,'calendar') AND EXISTS (
    SELECT FROM workspace_calendar_publishers p
    WHERE p.workspace_id=target AND p.user_id=app_user_id()
  )
$$;
REVOKE ALL ON FUNCTION can_publish_workspace_event(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_publish_workspace_event(uuid) TO dashboard_runtime;

-- A null project identifies a company event. Project invitations retain their roster foreign key.
ALTER TABLE calendar_events ALTER COLUMN project_id DROP NOT NULL;
ALTER TABLE calendar_invitations ALTER COLUMN project_id DROP NOT NULL,
  ADD FOREIGN KEY(workspace_id,event_id) REFERENCES calendar_events ON DELETE CASCADE,
  ADD FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE;

CREATE POLICY workspace_visible_calendar_events ON calendar_events FOR SELECT USING (project_id IS NULL);
CREATE POLICY publish_workspace_calendar_event ON calendar_events FOR INSERT WITH CHECK (
  project_id IS NULL AND organizer_id=app_user_id() AND can_publish_workspace_event(workspace_id)
);
CREATE POLICY manage_workspace_calendar_event ON calendar_events FOR UPDATE USING (
  project_id IS NULL AND organizer_id=app_user_id() AND can_publish_workspace_event(workspace_id)
);
CREATE POLICY invite_workspace_calendar_participants ON calendar_invitations FOR INSERT WITH CHECK (
  project_id IS NULL AND can_publish_workspace_event(workspace_id) AND active_workspace_member(user_id,workspace_id)
  AND EXISTS (SELECT FROM identities i WHERE i.id=calendar_invitations.user_id AND i.enabled)
  AND EXISTS (
    SELECT FROM calendar_events e
    WHERE e.workspace_id=calendar_invitations.workspace_id AND e.id=calendar_invitations.event_id
      AND e.project_id IS NULL AND e.organizer_id=app_user_id()
  )
);

CREATE OR REPLACE VIEW calendar_entries WITH (security_invoker=true) AS
SELECT e.workspace_id,e.id,e.project_id,e.title,e.description,coalesce(e.event_day,e.starts_at::date) AS event_day,e.cancelled,
  e.revision AS event_version,e.changed_by,e.changed_at,i.read_revision,
  CASE WHEN i.user_id IS NULL THEN NULL WHEN i.answered_schedule=e.schedule_revision THEN i.response ELSE 'pending' END AS response,
  (i.version + e.schedule_revision - 1) AS version,
  e.starts_at,e.ends_at,e.time_zone,coalesce(e.event_day,(e.ends_at - interval '1 microsecond')::date) AS last_day,
  CASE WHEN e.project_id IS NULL THEN 'workspace' ELSE 'project' END AS visibility,
  CASE WHEN e.project_id IS NULL THEN e.organizer_id=app_user_id() AND can_publish_workspace_event(e.workspace_id)
    ELSE project_manager(e.workspace_id,e.project_id) END AS can_edit
FROM calendar_events e LEFT JOIN calendar_invitations i
  ON i.workspace_id=e.workspace_id AND i.event_id=e.id AND i.user_id=app_user_id()
WHERE e.project_id IS NULL OR i.user_id IS NOT NULL;

-- Visibility of a company event does not grant access to another participant's notification history.
ALTER POLICY notice_reader ON calendar_notices USING (
  actor_id<>app_user_id() AND EXISTS (
    SELECT FROM calendar_entries e WHERE e.workspace_id=calendar_notices.workspace_id
      AND e.id=calendar_notices.event_id AND e.read_revision IS NOT NULL
  )
);
