ALTER TABLE profile_preferences
  ADD COLUMN calendar_notices boolean NOT NULL DEFAULT true,
  ADD COLUMN task_assignment_notices boolean NOT NULL DEFAULT true;
GRANT UPDATE(calendar_notices,task_assignment_notices) ON profile_preferences TO dashboard_runtime;

CREATE FUNCTION calendar_notices_enabled() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT coalesce((SELECT p.calendar_notices FROM public.profile_preferences p
    WHERE p.user_id=public.app_user_id()),true)
$$;
REVOKE ALL ON FUNCTION calendar_notices_enabled() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION calendar_notices_enabled() TO dashboard_runtime;

ALTER POLICY notice_reader ON calendar_notices USING (
  calendar_notices_enabled() AND actor_id<>app_user_id() AND EXISTS (
    SELECT FROM calendar_entries e WHERE e.workspace_id=calendar_notices.workspace_id
      AND e.id=calendar_notices.event_id AND e.read_revision IS NOT NULL
  )
);

CREATE OR REPLACE VIEW visible_assignment_notices WITH (security_invoker=true) AS
SELECT t.workspace_id,t.id AS task_id,t.title,e.notice_id,e.assignee_id,e.occurred_at
FROM tasks t
JOIN LATERAL (
  SELECT notice_id,assignee_id,actor_id,occurred_at
  FROM assignment_events
  WHERE workspace_id=t.workspace_id AND task_id=t.id
  ORDER BY version DESC LIMIT 1
) e ON true
WHERE t.shared AND t.assignee_id=app_user_id() AND e.assignee_id=t.assignee_id
  AND e.actor_id<>e.assignee_id
  AND coalesce((SELECT task_assignment_notices FROM profile_preferences WHERE user_id=app_user_id()),true);
