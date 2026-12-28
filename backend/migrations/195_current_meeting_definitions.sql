-- Databases created before 25 December 2026 can hold earlier definitions of
-- migrations 066 and 102, which changed after they had been applied. This states
-- the current ones again. A database created later does not change.
CREATE OR REPLACE FUNCTION calendar_invitation_event(target uuid, event_id uuid)
RETURNS public.calendar_events LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE event public.calendar_events%ROWTYPE;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE
    OR public.workspace_module_enabled(target,'calendar') IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar access denied';
  END IF;
  SELECT e.* INTO event FROM public.calendar_events e WHERE e.workspace_id=target AND e.id=event_id;
  IF NOT FOUND OR event.personal OR event.meeting_only THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Calendar event unavailable';
  END IF;
  IF event.organizer_id<>public.app_user_id() OR (CASE WHEN event.project_id IS NULL THEN
       public.can_publish_workspace_event(target) AND public.can_read_workspace_members(target)
       ELSE public.project_manager(target,event.project_id)
     END) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Current organizer permission required';
  END IF;
  RETURN event;
END $$;

CREATE OR REPLACE FUNCTION organize_project_calendar_event(target uuid, event_id uuid) RETURNS public.calendar_events
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE event public.calendar_events%ROWTYPE;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE
    OR public.workspace_module_enabled(target,'calendar') IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar access denied';
  END IF;
  SELECT e.* INTO event FROM public.calendar_events e WHERE e.workspace_id=target AND e.id=event_id;
  IF NOT FOUND OR event.project_id IS NULL OR event.meeting_only THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Project event unavailable';
  END IF;
  IF event.organizer_id<>public.app_user_id() OR NOT public.project_manager(target,event.project_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Only the current organizer can manage invitations';
  END IF;
  RETURN event;
END $$;

CREATE OR REPLACE FUNCTION save_meeting(target uuid, meeting uuid, expected integer, title text, agenda text, project uuid,
    start_time timestamptz, end_time timestamptz, zone text, invitees uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); current_event record; actual_version integer;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE OR NOT public.meeting_enabled(target) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meetings unavailable';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || meeting::text,7342));
  IF public.meeting_member_eligible(target,actor,project) IS NOT TRUE OR
    (CASE WHEN project IS NULL THEN public.can_publish_workspace_event(target) AND public.can_read_workspace_members(target)
      ELSE public.project_manager(target,project) END) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meeting project membership required';
  END IF;
  IF NOT isfinite(start_time) OR NOT isfinite(end_time) OR end_time<=clock_timestamp()
    OR end_time-start_time NOT BETWEEN interval '1 minute' AND interval '8 hours'
    OR NOT EXISTS (SELECT FROM pg_timezone_names WHERE name=zone)
    OR cardinality(invitees)>49 OR array_position(invitees,NULL) IS NOT NULL
    OR EXISTS (SELECT FROM unnest(invitees) member WHERE NOT public.meeting_member_eligible(target,member,project))
  THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid meeting schedule or participant'; END IF;
  IF expected=0 THEN
    INSERT INTO public.calendar_events(workspace_id,id,project_id,organizer_id,title,description,starts_at,ends_at,time_zone,meeting_only)
      VALUES(target,meeting,project,actor,title,agenda,start_time,end_time,zone,true);
    INSERT INTO public.meetings(workspace_id,id) VALUES(target,meeting);
    actual_version := 1;
  ELSE
    SELECT m.state,m.revision,e.organizer_id,e.project_id,e.revision AS event_revision INTO current_event
      FROM public.meetings m JOIN public.calendar_events e USING (workspace_id,id)
      WHERE m.workspace_id=target AND m.id=meeting FOR UPDATE OF m,e;
    IF NOT FOUND OR current_event.organizer_id<>actor THEN
      RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Meeting unavailable';
    END IF;
    IF current_event.state<>'scheduled' OR current_event.revision<>expected
      OR current_event.project_id IS DISTINCT FROM project OR current_event.event_revision>=4194304 THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting has changed';
    END IF;
    UPDATE public.calendar_events e SET title=save_meeting.title,description=agenda,
      starts_at=start_time,ends_at=end_time,time_zone=zone WHERE e.workspace_id=target AND e.id=meeting
      RETURNING e.revision INTO actual_version;
    UPDATE public.meetings SET revision=expected+1 WHERE workspace_id=target AND id=meeting;
    DELETE FROM public.calendar_invitations i WHERE i.workspace_id=target AND i.event_id=meeting
      AND i.user_id<>actor AND NOT i.user_id=ANY(invitees);
    DELETE FROM public.meeting_participants p WHERE p.workspace_id=target AND p.meeting_id=meeting
      AND p.user_id<>actor AND NOT p.user_id=ANY(invitees);
  END IF;
  INSERT INTO public.meeting_participants(workspace_id,meeting_id,user_id)
    SELECT target,meeting,member FROM (SELECT DISTINCT unnest(invitees || actor) AS member) ids ON CONFLICT DO NOTHING;
  INSERT INTO public.calendar_invitations(workspace_id,project_id,event_id,user_id,invited_revision)
    SELECT target,project,meeting,member,actual_version FROM (SELECT DISTINCT unnest(invitees || actor) AS member) ids
    ON CONFLICT DO NOTHING;
  UPDATE public.calendar_invitations i SET response='accepted',version=version+1
    FROM public.calendar_events e
    WHERE i.workspace_id=target AND i.event_id=meeting AND i.user_id=actor
      AND e.workspace_id=target AND e.id=meeting
      AND (i.response<>'accepted' OR i.answered_schedule<>e.schedule_revision);
  INSERT INTO public.meeting_events(workspace_id,meeting_id,revision,actor_id,action)
    VALUES(target,meeting,expected+1,actor,CASE WHEN expected=0 THEN 'schedule' ELSE 'edit' END);
END $$;

CREATE OR REPLACE FUNCTION change_meeting(target uuid, meeting uuid, expected integer, command text, member uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); state record; evictions uuid[];
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE OR NOT public.meeting_enabled(target) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meetings unavailable';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || meeting::text,7342));
  SELECT m.state,m.revision,e.organizer_id,e.project_id,e.starts_at,e.ends_at INTO state
    FROM public.meetings m JOIN public.calendar_events e USING (workspace_id,id)
    WHERE m.workspace_id=target AND m.id=meeting FOR UPDATE OF m;
  IF NOT FOUND OR state.organizer_id<>actor OR NOT public.meeting_member_eligible(target,actor,state.project_id) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Meeting unavailable';
  END IF;
  IF state.revision<>expected THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting has changed';
  END IF;
  CASE command
    WHEN 'start' THEN
      IF state.state<>'scheduled' OR state.ends_at<=clock_timestamp() OR state.starts_at>clock_timestamp()+interval '15 minutes' THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting cannot start';
      END IF;
      UPDATE public.meetings SET state='live',started_at=clock_timestamp() WHERE workspace_id=target AND id=meeting;
    WHEN 'end' THEN
      IF state.state<>'live' THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting cannot end'; END IF;
      UPDATE public.meetings SET state='ended',ended_at=clock_timestamp() WHERE workspace_id=target AND id=meeting;
    WHEN 'cancel' THEN
      IF state.state<>'scheduled' THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting cannot be cancelled'; END IF;
      UPDATE public.calendar_events SET cancelled=true WHERE workspace_id=target AND id=meeting;
      UPDATE public.meetings SET state='cancelled' WHERE workspace_id=target AND id=meeting;
    WHEN 'admit','remove' THEN
      IF state.state<>'live' OR state.ends_at<=clock_timestamp() OR member IS NULL OR member=actor THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Participant moderation unavailable';
      END IF;
      UPDATE public.meeting_participants p SET access=CASE WHEN command='admit' THEN 'admitted' ELSE 'removed' END
      WHERE p.workspace_id=target AND p.meeting_id=meeting AND p.user_id=member AND (
        (command='admit' AND p.access='waiting' AND public.meeting_member_eligible(target,member,state.project_id))
        OR (command='remove' AND p.access IN ('waiting','admitted')));
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Participant state changed'; END IF;
    ELSE RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid meeting action';
  END CASE;
  UPDATE public.meetings SET revision=expected+1 WHERE workspace_id=target AND id=meeting;
  INSERT INTO public.meeting_events(workspace_id,meeting_id,revision,actor_id,member_id,action)
    VALUES(target,meeting,expected+1,actor,member,command);
  IF command IN ('end','remove') THEN
    WITH ended AS (
      UPDATE public.meeting_room_sessions s SET left_at=clock_timestamp()
      WHERE s.workspace_id=target AND s.meeting_id=meeting AND s.left_at IS NULL
        AND (command='end' OR s.user_id=member) RETURNING s.id
    ) SELECT ARRAY(SELECT id FROM ended) INTO evictions;
  END IF;
  RETURN public.meeting_payload(target,meeting) || jsonb_build_object('evictions',coalesce(evictions,ARRAY[]::uuid[]));
END $$;

CREATE OR REPLACE FUNCTION leave_meeting_room(target uuid, meeting uuid, token_digest text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE media_id uuid;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace access denied';
  END IF;
  UPDATE public.meeting_room_sessions s SET left_at=clock_timestamp()
    WHERE s.workspace_id=target AND s.meeting_id=meeting AND s.user_id=public.app_user_id()
      AND s.session_digest=token_digest AND s.left_at IS NULL
    RETURNING s.id INTO media_id;
  RETURN media_id;
END $$;
REVOKE ALL ON FUNCTION leave_meeting_room(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leave_meeting_room(uuid,uuid,text) TO dashboard_runtime;

DROP POLICY IF EXISTS meeting_project_roster ON project_members;
CREATE POLICY meeting_project_roster ON project_members FOR SELECT TO CURRENT_USER USING (permitted_workspace(workspace_id));

CREATE OR REPLACE FUNCTION can_read_workspace_settings_audit(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND EXISTS (
    SELECT FROM public.workspace_settings_audit_readers r
    WHERE r.workspace_id=target AND r.user_id=public.app_user_id() AND r.expires_at>statement_timestamp()
  )
$$;
