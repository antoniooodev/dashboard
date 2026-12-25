ALTER TABLE profile_preferences ADD COLUMN event_reminders boolean NOT NULL DEFAULT true;
GRANT UPDATE(event_reminders) ON profile_preferences TO dashboard_runtime;

CREATE TABLE calendar_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  position bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  workspace_id uuid NOT NULL,
  event_id uuid NOT NULL,
  revision integer NOT NULL CHECK(revision > 0),
  kind text NOT NULL CHECK(kind IN ('invitation','updated','cancelled')),
  actor_id uuid NOT NULL,
  occurred_at timestamptz,
  UNIQUE(workspace_id,event_id,revision),
  FOREIGN KEY(workspace_id,event_id) REFERENCES calendar_events ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,actor_id) REFERENCES memberships
);
-- Earlier versions retained only the latest change and no creation timestamp.
INSERT INTO calendar_notices(workspace_id,event_id,revision,kind,actor_id)
SELECT workspace_id,id,1,'invitation',organizer_id FROM calendar_events ORDER BY workspace_id,id;
INSERT INTO calendar_notices(workspace_id,event_id,revision,kind,actor_id,occurred_at)
SELECT workspace_id,id,revision,CASE WHEN cancelled THEN 'cancelled' ELSE 'updated' END,changed_by,changed_at
FROM calendar_events WHERE revision>1 ORDER BY changed_at,id;
CREATE INDEX calendar_notices_by_workspace ON calendar_notices(workspace_id,position DESC);
ALTER TABLE calendar_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY notice_reader ON calendar_notices FOR SELECT USING (
  actor_id<>app_user_id() AND EXISTS (
    SELECT 1 FROM calendar_entries e WHERE e.workspace_id=calendar_notices.workspace_id AND e.id=calendar_notices.event_id
  )
);
-- The trigger is the sole writer. Bind each record to the event mutation in its transaction.
CREATE FUNCTION append_calendar_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO public.calendar_notices(workspace_id,event_id,revision,kind,actor_id,occurred_at)
  VALUES(NEW.workspace_id,NEW.id,NEW.revision,
    CASE WHEN TG_OP='INSERT' THEN 'invitation' WHEN NEW.cancelled THEN 'cancelled' ELSE 'updated' END,
    coalesce(NEW.changed_by,NEW.organizer_id),clock_timestamp());
  RETURN NULL;
END $$;
CREATE POLICY notice_writer ON calendar_notices FOR INSERT TO CURRENT_USER WITH CHECK(true);
REVOKE ALL ON FUNCTION append_calendar_notice() FROM PUBLIC;
CREATE TRIGGER append_calendar_notice AFTER INSERT OR UPDATE ON calendar_events
  FOR EACH ROW EXECUTE FUNCTION append_calendar_notice();
ALTER TABLE calendar_invitations ALTER COLUMN read_revision SET DEFAULT 0;
GRANT SELECT ON calendar_notices TO dashboard_runtime;
