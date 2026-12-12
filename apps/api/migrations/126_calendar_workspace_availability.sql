CREATE TABLE calendar_workspace_availability_sharing (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE calendar_workspace_availability_sharing ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_workspace_availability_sharing FORCE ROW LEVEL SECURITY;
CREATE POLICY own_workspace_calendar_availability ON calendar_workspace_availability_sharing
  TO dashboard_runtime USING (
    user_id=app_user_id() AND permitted_workspace(workspace_id) AND workspace_module_enabled(workspace_id,'calendar')
  );
CREATE POLICY read_workspace_calendar_availability ON calendar_workspace_availability_sharing
  FOR SELECT TO CURRENT_USER USING (true);
GRANT SELECT, INSERT, DELETE ON calendar_workspace_availability_sharing TO dashboard_runtime;

CREATE FUNCTION check_workspace_calendar_availability(target uuid, event_id uuid, drafts jsonb, participants uuid[])
RETURNS TABLE(id uuid,name text,status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE event public.calendar_events%ROWTYPE; slots tstzrange[]; eligible uuid[];
BEGIN
  event := public.calendar_invitation_event(target,event_id);
  IF event.project_id IS NOT NULL OR event.meeting_only OR event.cancelled THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Workspace Calendar event unavailable';
  END IF;
  IF jsonb_typeof(drafts) IS DISTINCT FROM 'array' OR jsonb_array_length(drafts) NOT BETWEEN 1 AND 100
     OR cardinality(participants)>100 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid Calendar availability scope';
  END IF;
  SELECT array_agg(member.user_id) INTO eligible
    FROM public.memberships member
    WHERE member.workspace_id=target AND member.user_id<>event.organizer_id
      AND public.active_workspace_member(member.user_id,target)
      AND (member.user_id=ANY(participants) OR (participants IS NULL AND EXISTS (
        SELECT FROM public.calendar_invitations i
        WHERE i.workspace_id=target AND i.event_id=event.id AND i.user_id=member.user_id
      )));
  IF coalesce(cardinality(eligible),0)>100 OR (participants IS NOT NULL AND EXISTS (
    SELECT FROM unnest(participants) AS requested(user_id)
    WHERE requested.user_id IS NULL OR
      (requested.user_id<>event.organizer_id AND NOT coalesce(requested.user_id=ANY(eligible),false))
  )) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Choose up to 100 active workspace members';
  END IF;

  SELECT array_agg(tstzrange(coalesce(t."start",t.day::timestamptz),
    coalesce(t."end",(coalesce(t."lastDay",t.day)+1)::timestamptz),'[)')) INTO slots
  FROM jsonb_to_recordset(drafts) AS t(day date, "lastDay" date, "start" timestamptz, "end" timestamptz);
  RETURN QUERY SELECT i.id,i.name,
    CASE WHEN s.user_id IS NULL THEN 'not_shared'
         WHEN public.calendar_member_is_busy(target,i.id,slots,event.id) THEN 'busy'
         ELSE 'free' END
    FROM public.identities i
    LEFT JOIN public.calendar_workspace_availability_sharing s
      ON s.workspace_id=target AND s.user_id=i.id
    WHERE i.id=ANY(eligible)
    ORDER BY lower(i.name),i.id;
END $$;
REVOKE ALL ON FUNCTION check_workspace_calendar_availability(uuid,uuid,jsonb,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION check_workspace_calendar_availability(uuid,uuid,jsonb,uuid[]) TO dashboard_runtime;
