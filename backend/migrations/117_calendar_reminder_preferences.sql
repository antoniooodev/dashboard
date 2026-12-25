ALTER TABLE profile_preferences
  ADD COLUMN event_reminder_minutes integer NOT NULL DEFAULT 15 CHECK (event_reminder_minutes BETWEEN 1 AND 1440),
  ADD COLUMN event_quiet_start time(0),
  ADD COLUMN event_quiet_end time(0),
  ADD CHECK (
    (event_quiet_start IS NULL AND event_quiet_end IS NULL)
    OR (event_quiet_start IS NOT NULL AND event_quiet_end IS NOT NULL
      AND event_quiet_start<>event_quiet_end AND event_quiet_start<time '24:00' AND event_quiet_end<time '24:00')
  );
GRANT UPDATE(event_reminder_minutes,event_quiet_start,event_quiet_end) ON profile_preferences TO dashboard_runtime;
