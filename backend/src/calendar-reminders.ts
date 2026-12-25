export const pendingCalendarReminders = `
  SELECT e.id,e.title,e.event_day,e.starts_at,e.ends_at,e.time_zone,
    e.starts_at-make_interval(mins=>coalesce(p.event_reminder_minutes,15)) AS remind_at
  FROM calendar_entries e
  LEFT JOIN profile_preferences p ON p.user_id=app_user_id()
  WHERE e.workspace_id=$1 AND NOT e.cancelled AND (e.response='accepted' OR e.visibility='personal')
    AND coalesce(p.event_reminders,true)
    AND (p.event_quiet_start IS NULL OR NOT CASE WHEN p.event_quiet_start<p.event_quiet_end
      THEN localtime>=p.event_quiet_start AND localtime<p.event_quiet_end
      ELSE localtime>=p.event_quiet_start OR localtime<p.event_quiet_end END)
    AND e.starts_at>now() AND e.starts_at<=now()+make_interval(mins=>coalesce(p.event_reminder_minutes,15))
`;
