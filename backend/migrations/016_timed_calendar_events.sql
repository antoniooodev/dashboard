ALTER TABLE calendar_events ALTER COLUMN event_day DROP NOT NULL,
  ADD starts_at timestamptz, ADD ends_at timestamptz, ADD time_zone text,
  ADD CHECK ((event_day IS NOT NULL AND starts_at IS NULL AND ends_at IS NULL AND time_zone IS NULL)
    OR (event_day IS NULL AND starts_at IS NOT NULL AND ends_at IS NOT NULL
      AND ends_at > starts_at AND time_zone IS NOT NULL AND length(time_zone) BETWEEN 1 AND 80));
CREATE INDEX calendar_events_by_start ON calendar_events(workspace_id,starts_at) WHERE starts_at IS NOT NULL;
GRANT INSERT(starts_at,ends_at,time_zone), UPDATE(starts_at,ends_at,time_zone) ON calendar_events TO dashboard_runtime;

CREATE OR REPLACE FUNCTION record_calendar_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled THEN RAISE EXCEPTION 'Event is cancelled' USING ERRCODE='23514'; END IF;
  NEW.revision := OLD.revision + 1;
  IF ROW(NEW.event_day,NEW.starts_at,NEW.ends_at,NEW.time_zone)
     IS DISTINCT FROM ROW(OLD.event_day,OLD.starts_at,OLD.ends_at,OLD.time_zone)
  THEN NEW.schedule_revision := OLD.schedule_revision + 1; END IF;
  NEW.changed_by := app_user_id();
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;

-- Each request sets the connection timezone to the current user's saved IANA zone.
CREATE OR REPLACE VIEW calendar_entries WITH (security_invoker=true) AS
SELECT e.workspace_id,e.id,e.project_id,e.title,e.description,coalesce(e.event_day,e.starts_at::date) AS event_day,e.cancelled,
  e.revision AS event_version,e.changed_by,e.changed_at,i.read_revision,
  CASE WHEN i.answered_schedule=e.schedule_revision THEN i.response ELSE 'pending' END AS response,
  (i.version + e.schedule_revision - 1) AS version,
  e.starts_at,e.ends_at,e.time_zone,coalesce(e.event_day,(e.ends_at - interval '1 microsecond')::date) AS last_day
FROM calendar_events e JOIN calendar_invitations i ON i.workspace_id=e.workspace_id AND i.event_id=e.id
WHERE i.user_id=app_user_id();
