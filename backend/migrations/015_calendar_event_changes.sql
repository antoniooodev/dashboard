ALTER TABLE calendar_events
  ADD description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  ADD cancelled boolean NOT NULL DEFAULT false,
  ADD revision integer NOT NULL DEFAULT 1,
  ADD schedule_revision integer NOT NULL DEFAULT 1,
  ADD changed_at timestamptz,
  ADD changed_by uuid,
  ADD FOREIGN KEY(workspace_id,changed_by) REFERENCES memberships;
ALTER TABLE calendar_invitations
  ADD answered_schedule integer NOT NULL DEFAULT 1,
  ADD read_revision integer NOT NULL DEFAULT 1;

CREATE POLICY manage_invited_event ON calendar_events FOR UPDATE USING (
  project_manager(workspace_id,project_id) AND EXISTS (
    SELECT FROM calendar_invitations i WHERE i.workspace_id=calendar_events.workspace_id
      AND i.event_id=calendar_events.id AND i.user_id=app_user_id()
  )
);
REVOKE INSERT ON calendar_events FROM dashboard_runtime;
GRANT INSERT(workspace_id,project_id,id,organizer_id,title,event_day,description),
  UPDATE(title,event_day,description,cancelled) ON calendar_events TO dashboard_runtime;
GRANT UPDATE(read_revision) ON calendar_invitations TO dashboard_runtime;

CREATE FUNCTION record_calendar_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled THEN RAISE EXCEPTION 'Event is cancelled' USING ERRCODE='23514'; END IF;
  NEW.revision := OLD.revision + 1;
  IF NEW.event_day <> OLD.event_day THEN NEW.schedule_revision := OLD.schedule_revision + 1; END IF;
  NEW.changed_by := app_user_id();
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER calendar_change BEFORE UPDATE ON calendar_events FOR EACH ROW
  EXECUTE FUNCTION record_calendar_change();

CREATE FUNCTION bind_calendar_response() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT schedule_revision INTO STRICT NEW.answered_schedule FROM calendar_events
    WHERE workspace_id=NEW.workspace_id AND id=NEW.event_id AND NOT cancelled;
  RETURN NEW;
END $$;
CREATE TRIGGER bind_response BEFORE UPDATE OF response ON calendar_invitations FOR EACH ROW
  EXECUTE FUNCTION bind_calendar_response();

-- Keep old RSVP version tokens valid until the first schedule change.
CREATE VIEW calendar_entries WITH (security_invoker=true) AS
SELECT e.workspace_id,e.id,e.project_id,e.title,e.description,e.event_day,e.cancelled,
  e.revision AS event_version,e.changed_by,e.changed_at,i.read_revision,
  CASE WHEN i.answered_schedule=e.schedule_revision THEN i.response ELSE 'pending' END AS response,
  (i.version + e.schedule_revision - 1) AS version
FROM calendar_events e JOIN calendar_invitations i ON i.workspace_id=e.workspace_id AND i.event_id=e.id
WHERE i.user_id=app_user_id();
GRANT SELECT ON calendar_entries TO dashboard_runtime;
