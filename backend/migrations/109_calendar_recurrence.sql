ALTER TABLE calendar_events
  ADD COLUMN series_id uuid,
  ADD COLUMN series_ordinal smallint,
  ADD COLUMN series_size smallint,
  ADD COLUMN series_original_day date,
  ADD FOREIGN KEY (workspace_id,series_id) REFERENCES calendar_events(workspace_id,id),
  ADD CONSTRAINT calendar_series_instance CHECK (
    num_nonnulls(series_id,series_ordinal,series_size,series_original_day)=0
    OR (num_nonnulls(series_id,series_ordinal,series_size,series_original_day)=4
      AND NOT meeting_only AND series_size BETWEEN 2 AND 100
      AND series_ordinal BETWEEN 1 AND series_size AND ((series_ordinal=1)=(series_id=id)))
  ),
  ADD UNIQUE (workspace_id,series_id,series_ordinal);

GRANT INSERT(series_id,series_ordinal,series_size,series_original_day)
  ON calendar_events TO dashboard_runtime;

CREATE OR REPLACE VIEW calendar_entries WITH (security_invoker=true) AS
SELECT e.workspace_id,e.id,e.project_id,e.title,e.description,coalesce(e.event_day,e.starts_at::date) AS event_day,e.cancelled,
  e.revision AS event_version,e.changed_by,e.changed_at,i.read_revision,
  CASE WHEN i.user_id IS NULL THEN NULL WHEN i.answered_schedule=e.schedule_revision THEN i.response ELSE 'pending' END AS response,
  (i.version + e.schedule_revision - 1) AS version,
  e.starts_at,e.ends_at,e.time_zone,coalesce(e.event_last_day,e.event_day,(e.ends_at - interval '1 microsecond')::date) AS last_day,
  CASE WHEN e.personal THEN 'personal' WHEN e.project_id IS NULL THEN 'workspace' ELSE 'project' END AS visibility,
  CASE WHEN e.meeting_only THEN false WHEN e.personal THEN e.organizer_id=app_user_id()
    WHEN e.project_id IS NULL THEN e.organizer_id=app_user_id() AND can_publish_workspace_event(e.workspace_id)
    ELSE project_manager(e.workspace_id,e.project_id) END AS can_edit,
  i.invited_revision,
  (NOT e.meeting_only AND NOT e.personal AND e.organizer_id=app_user_id() AND CASE WHEN e.project_id IS NULL
    THEN can_publish_workspace_event(e.workspace_id) AND can_read_workspace_members(e.workspace_id)
    ELSE project_manager(e.workspace_id,e.project_id) END) AS can_manage_participants,
  (i.version::bigint + e.schedule_revision-1 + (i.invited_revision-1)::bigint*2147483648)::double precision AS rsvp_version,
  CASE WHEN e.meeting_only THEN e.id END AS meeting_id,
  e.series_id,e.series_ordinal,e.series_size,e.series_original_day
FROM calendar_events e LEFT JOIN calendar_invitations i
  ON i.workspace_id=e.workspace_id AND i.event_id=e.id AND i.user_id=app_user_id() AND NOT e.personal
WHERE e.project_id IS NULL OR i.user_id IS NOT NULL;

