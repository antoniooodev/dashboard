CREATE TABLE permanent_meeting_rooms (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  source_meeting_id uuid NOT NULL,
  current_meeting_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,id),
  UNIQUE(workspace_id,source_meeting_id),
  FOREIGN KEY(workspace_id,source_meeting_id) REFERENCES meetings,
  FOREIGN KEY(workspace_id,current_meeting_id) REFERENCES meetings
);
ALTER TABLE permanent_meeting_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE permanent_meeting_rooms FORCE ROW LEVEL SECURITY;
CREATE POLICY manage_permanent_meeting_rooms ON permanent_meeting_rooms TO CURRENT_USER USING(true);

CREATE FUNCTION read_permanent_meeting_rooms(target uuid,room uuid)
RETURNS TABLE(id uuid,title text,host boolean,meeting_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT r.id,e.title,e.organizer_id=public.app_user_id(),
    CASE WHEN m.state='live' AND live.ends_at>statement_timestamp()
        AND public.meeting_payload(target,m.id) IS NOT NULL THEN m.id END
  FROM public.permanent_meeting_rooms r
  JOIN public.calendar_events e ON (e.workspace_id,e.id)=(r.workspace_id,r.source_meeting_id)
  LEFT JOIN public.meetings m ON (m.workspace_id,m.id)=(r.workspace_id,r.current_meeting_id)
  LEFT JOIN public.calendar_events live ON (live.workspace_id,live.id)=(m.workspace_id,m.id)
  WHERE r.workspace_id=target AND (room IS NULL OR r.id=room)
    AND public.meeting_payload(target,r.source_meeting_id) IS NOT NULL
    AND EXISTS(SELECT FROM public.meeting_participants p
      WHERE (p.workspace_id,p.meeting_id,p.user_id)=(r.workspace_id,r.source_meeting_id,public.app_user_id())
        AND p.access<>'removed')
  ORDER BY r.created_at DESC,r.id LIMIT 50
$$;

CREATE FUNCTION create_permanent_meeting_room(target uuid,source uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result uuid;
BEGIN
  IF NOT public.meeting_guest_host(target,source) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Meeting unavailable';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || source::text,7342));
  INSERT INTO public.permanent_meeting_rooms(workspace_id,id,source_meeting_id)
    VALUES(target,gen_random_uuid(),source) ON CONFLICT(workspace_id,source_meeting_id) DO NOTHING;
  SELECT id INTO result FROM public.permanent_meeting_rooms WHERE (workspace_id,source_meeting_id)=(target,source);
  RETURN result;
END $$;

CREATE FUNCTION open_permanent_meeting_room(target uuid,room uuid)
RETURNS TABLE(meeting_id uuid,opened boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE space public.permanent_meeting_rooms%ROWTYPE; source record; next_id uuid:=gen_random_uuid(); started timestamptz;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE OR NOT public.meeting_enabled(target) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meetings unavailable';
  END IF;
  SELECT * INTO space FROM public.permanent_meeting_rooms r WHERE (r.workspace_id,r.id)=(target,room) FOR UPDATE;
  IF NOT FOUND OR NOT public.meeting_guest_host(target,space.source_meeting_id) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Room unavailable';
  END IF;
  IF EXISTS(SELECT FROM public.meetings m JOIN public.calendar_events e USING(workspace_id,id)
    WHERE (m.workspace_id,m.id)=(target,space.current_meeting_id)
      AND m.state='live' AND e.ends_at>clock_timestamp()) THEN
    RETURN QUERY SELECT space.current_meeting_id,false;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text || space.source_meeting_id::text,7342));
  SELECT e.title,e.description,e.project_id,e.time_zone,m.e2ee INTO source
    FROM public.meetings m JOIN public.calendar_events e USING(workspace_id,id)
    WHERE (m.workspace_id,m.id)=(target,space.source_meeting_id);
  started:=clock_timestamp();
  PERFORM public.save_meeting(target,next_id,0,source.title,source.description,source.project_id,
    started,started+interval '1 hour',source.time_zone,
    ARRAY(SELECT p.user_id FROM public.meeting_participants p
      WHERE (p.workspace_id,p.meeting_id)=(target,space.source_meeting_id) AND p.user_id<>public.app_user_id()
        AND p.access<>'removed' AND public.meeting_member_eligible(target,p.user_id,source.project_id)));
  IF source.e2ee THEN PERFORM public.enable_meeting_e2ee(target,next_id); END IF;
  PERFORM public.change_meeting(target,next_id,1,'start',NULL);
  UPDATE public.permanent_meeting_rooms r SET current_meeting_id=next_id WHERE (r.workspace_id,r.id)=(target,room);
  RETURN QUERY SELECT next_id,true;
END $$;

REVOKE ALL ON FUNCTION read_permanent_meeting_rooms(uuid,uuid),create_permanent_meeting_room(uuid,uuid),
  open_permanent_meeting_room(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_permanent_meeting_rooms(uuid,uuid),create_permanent_meeting_room(uuid,uuid),
  open_permanent_meeting_room(uuid,uuid) TO dashboard_runtime;
