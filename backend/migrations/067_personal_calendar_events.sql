ALTER TABLE calendar_events ADD COLUMN personal boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT personal OR project_id IS NULL);
GRANT INSERT(personal) ON calendar_events TO dashboard_runtime;

ALTER POLICY invited_events ON calendar_events USING (
  NOT personal AND EXISTS (
    SELECT FROM calendar_invitations i WHERE i.workspace_id=calendar_events.workspace_id
      AND i.event_id=calendar_events.id AND i.user_id=app_user_id()
  )
);
ALTER POLICY workspace_visible_calendar_events ON calendar_events USING (project_id IS NULL AND NOT personal);
ALTER POLICY publish_workspace_calendar_event ON calendar_events WITH CHECK (
  project_id IS NULL AND NOT personal AND organizer_id=app_user_id() AND can_publish_workspace_event(workspace_id)
);
ALTER POLICY manage_workspace_calendar_event ON calendar_events USING (
  project_id IS NULL AND NOT personal AND organizer_id=app_user_id() AND can_publish_workspace_event(workspace_id)
);
ALTER POLICY invite_workspace_calendar_participants ON calendar_invitations WITH CHECK (
  project_id IS NULL AND can_publish_workspace_event(workspace_id) AND active_workspace_member(user_id,workspace_id)
  AND EXISTS (SELECT FROM identities i WHERE i.id=calendar_invitations.user_id AND i.enabled)
  AND EXISTS (
    SELECT FROM calendar_events e
    WHERE e.workspace_id=calendar_invitations.workspace_id AND e.id=calendar_invitations.event_id
      AND e.project_id IS NULL AND NOT e.personal AND e.organizer_id=app_user_id()
  )
);

CREATE POLICY own_personal_calendar_events ON calendar_events FOR SELECT USING (personal AND organizer_id=app_user_id());
CREATE POLICY create_personal_calendar_event ON calendar_events FOR INSERT WITH CHECK (personal AND organizer_id=app_user_id());
CREATE POLICY manage_personal_calendar_event ON calendar_events FOR UPDATE USING (personal AND organizer_id=app_user_id());

CREATE OR REPLACE VIEW calendar_entries WITH (security_invoker=true) AS
SELECT e.workspace_id,e.id,e.project_id,e.title,e.description,coalesce(e.event_day,e.starts_at::date) AS event_day,e.cancelled,
  e.revision AS event_version,e.changed_by,e.changed_at,i.read_revision,
  CASE WHEN i.user_id IS NULL THEN NULL WHEN i.answered_schedule=e.schedule_revision THEN i.response ELSE 'pending' END AS response,
  (i.version + e.schedule_revision - 1) AS version,
  e.starts_at,e.ends_at,e.time_zone,coalesce(e.event_day,(e.ends_at - interval '1 microsecond')::date) AS last_day,
  CASE WHEN e.personal THEN 'personal' WHEN e.project_id IS NULL THEN 'workspace' ELSE 'project' END AS visibility,
  CASE WHEN e.personal THEN e.organizer_id=app_user_id()
    WHEN e.project_id IS NULL THEN e.organizer_id=app_user_id() AND can_publish_workspace_event(e.workspace_id)
    ELSE project_manager(e.workspace_id,e.project_id) END AS can_edit
FROM calendar_events e LEFT JOIN calendar_invitations i
  ON i.workspace_id=e.workspace_id AND i.event_id=e.id AND i.user_id=app_user_id() AND NOT e.personal
WHERE e.project_id IS NULL OR i.user_id IS NOT NULL;

DROP TRIGGER append_calendar_notice ON calendar_events;
CREATE TRIGGER append_calendar_notice AFTER INSERT OR UPDATE ON calendar_events
  FOR EACH ROW WHEN (NOT NEW.personal) EXECUTE FUNCTION append_calendar_notice();
