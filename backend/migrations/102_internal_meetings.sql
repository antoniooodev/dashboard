ALTER TABLE workspace_modules DROP CONSTRAINT workspace_modules_module_check,
  ADD CHECK (module IN ('calendar','finance','meetings','notes','projects','storage','tasks'));
ALTER TABLE workspace_module_delegations
  DROP CONSTRAINT workspace_module_delegations_module_check,
  ADD CHECK (module IN ('calendar','finance','meetings','notes','projects','storage','tasks'));

ALTER TABLE workspace_module_changes
  DROP CONSTRAINT workspace_module_changes_module_check,
  ADD CHECK (module IN ('calendar','finance','meetings','notes','projects','storage','tasks'));

CREATE OR REPLACE FUNCTION workspace_module_can_enable(target uuid, feature text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE feature
    WHEN 'calendar' THEN public.workspace_module_enabled(target,'projects')
    WHEN 'meetings' THEN public.workspace_module_enabled(target,'calendar')
    WHEN 'tasks' THEN public.workspace_module_enabled(target,'projects')
    WHEN 'storage' THEN EXISTS (
      SELECT FROM public.workspace_storage_policies p WHERE p.workspace_id=target
    )
    ELSE true
  END
$$;

CREATE OR REPLACE FUNCTION change_workspace_module(target uuid, session_digest text, feature text,
  next_enabled boolean, expected_revision integer)
RETURNS TABLE(module text,enabled boolean,revision integer,can_enable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        previous public.workspace_module_changes%ROWTYPE;
        current_revision integer;
        current_enabled boolean;
        available boolean;
BEGIN
  IF feature IS NULL OR feature NOT IN ('calendar','finance','meetings','notes','projects','storage','tasks') OR next_enabled IS NULL
     OR expected_revision IS NULL OR expected_revision<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace module change';
  END IF;
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.workspace_module_delegations d
    WHERE d.workspace_id=target AND d.user_id=actor AND d.module=feature
      AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp()) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  SELECT EXISTS (SELECT FROM public.workspace_modules m
    WHERE m.workspace_id=target AND m.module=feature) INTO current_enabled;
  SELECT * INTO previous FROM public.workspace_module_changes h
    WHERE h.workspace_id=target AND h.module=feature ORDER BY h.revision DESC LIMIT 1;
  current_revision := coalesce(previous.revision,0);
  available := public.workspace_module_can_enable(target,feature);
  IF current_enabled=next_enabled AND (expected_revision=current_revision OR (
    current_revision-expected_revision=1 AND previous.actor_id=actor AND previous.enabled=next_enabled
  )) THEN
    RETURN QUERY SELECT feature,current_enabled,current_revision,available;
    RETURN;
  END IF;
  IF expected_revision<>current_revision OR current_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace module revision changed';
  END IF;
  IF next_enabled AND NOT available THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Workspace module dependency unavailable';
  END IF;
  IF next_enabled THEN
    INSERT INTO public.workspace_modules(workspace_id,module) VALUES(target,feature);
  ELSE
    DELETE FROM public.workspace_modules m WHERE m.workspace_id=target AND m.module=feature;
  END IF;
  INSERT INTO public.workspace_module_changes(workspace_id,module,revision,actor_id,enabled)
    VALUES(target,feature,current_revision+1,actor,next_enabled);
  RETURN QUERY SELECT feature,next_enabled,current_revision+1,available;
END $$;

ALTER TABLE create_requests DROP CONSTRAINT create_requests_operation_check,
  ADD CHECK (operation IN ('project','task','calendar_event','note','task_link','task_comment','expense','meeting'));

ALTER TABLE calendar_events ADD COLUMN meeting_only boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT meeting_only OR (NOT personal AND starts_at IS NOT NULL AND ends_at IS NOT NULL));
ALTER POLICY workspace_visible_calendar_events ON calendar_events
  USING (project_id IS NULL AND NOT personal AND NOT meeting_only);
CREATE POLICY calendar_meeting_visibility ON calendar_events AS RESTRICTIVE TO dashboard_runtime
  USING (NOT meeting_only OR workspace_module_enabled(workspace_id,'meetings'));
CREATE POLICY calendar_meeting_updates ON calendar_events AS RESTRICTIVE FOR UPDATE TO dashboard_runtime
  USING (NOT meeting_only) WITH CHECK (NOT meeting_only);

CREATE TABLE meetings (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'scheduled' CHECK (state IN ('scheduled','live','ended','cancelled')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  started_at timestamptz,
  ended_at timestamptz,
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,id) REFERENCES calendar_events(workspace_id,id),
  CHECK ((started_at IS NOT NULL)=(state IN ('live','ended'))),
  CHECK ((ended_at IS NOT NULL)=(state='ended'))
);

CREATE TABLE meeting_participants (
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  user_id uuid NOT NULL,
  access text NOT NULL DEFAULT 'invited' CHECK (access IN ('invited','waiting','admitted','removed')),
  PRIMARY KEY (workspace_id,meeting_id,user_id),
  FOREIGN KEY (workspace_id,meeting_id) REFERENCES meetings,
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships
);

CREATE TABLE meeting_room_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  user_id uuid NOT NULL,
  session_digest text NOT NULL CHECK (session_digest ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  joined_at timestamptz,
  left_at timestamptz,
  FOREIGN KEY (workspace_id,meeting_id,user_id) REFERENCES meeting_participants ON DELETE CASCADE
);
CREATE INDEX meeting_room_sessions_participant ON meeting_room_sessions(workspace_id,meeting_id,user_id,issued_at DESC);
CREATE UNIQUE INDEX meeting_room_sessions_active ON meeting_room_sessions(workspace_id,meeting_id,user_id) WHERE left_at IS NULL;

CREATE TABLE meeting_events (
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL,
  member_id uuid,
  action text NOT NULL CHECK (action IN ('schedule','edit','start','end','cancel','admit','remove')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,meeting_id,revision),
  FOREIGN KEY (workspace_id,meeting_id) REFERENCES meetings,
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,member_id) REFERENCES memberships
);

ALTER TABLE meetings ENABLE ROW LEVEL SECURITY;
ALTER TABLE meetings FORCE ROW LEVEL SECURITY;
ALTER TABLE meeting_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_participants FORCE ROW LEVEL SECURITY;
ALTER TABLE meeting_room_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_room_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE meeting_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_events FORCE ROW LEVEL SECURITY;
CREATE POLICY meetings_command ON meetings TO CURRENT_USER USING (true);
CREATE POLICY meeting_participants_command ON meeting_participants TO CURRENT_USER USING (true);
CREATE POLICY meeting_sessions_command ON meeting_room_sessions TO CURRENT_USER USING (true);
CREATE POLICY meeting_events_read ON meeting_events FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY meeting_events_append ON meeting_events FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE POLICY meeting_calendar_create ON calendar_events FOR INSERT TO CURRENT_USER
  WITH CHECK (meeting_only AND organizer_id=app_user_id() AND permitted_workspace(workspace_id));
CREATE POLICY meeting_project_roster ON project_members FOR SELECT TO CURRENT_USER USING (permitted_workspace(workspace_id));

CREATE FUNCTION meeting_enabled(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT public.workspace_module_enabled(target,'calendar') AND public.workspace_module_enabled(target,'meetings')
$$;

CREATE FUNCTION meeting_member_eligible(target uuid, member uuid, project uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
      JOIN public.workspaces w ON w.id=m.workspace_id
      WHERE m.workspace_id=target AND m.user_id=member AND m.active AND i.enabled AND w.active)
    AND (project IS NULL OR EXISTS (SELECT FROM public.project_members r
      WHERE r.workspace_id=target AND r.project_id=project AND r.user_id=member))
$$;

CREATE FUNCTION meeting_payload(target uuid, meeting uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('id',m.id,'title',e.title,'agenda',e.description,'project_id',e.project_id,
    'starts_at',e.starts_at,'ends_at',e.ends_at,'time_zone',e.time_zone,'state',CASE
      WHEN m.state IN ('scheduled','live') AND e.ends_at<=statement_timestamp() THEN 'ended' ELSE m.state END,
    'revision',m.revision,'host',e.organizer_id=public.app_user_id(),'host_name',h.name,'access',CASE WHEN e.organizer_id=public.app_user_id() THEN 'admitted' ELSE p.access END,
    'response',CASE WHEN i.answered_schedule=e.schedule_revision THEN i.response ELSE 'pending' END,
    'rsvp_version',(i.version::bigint+e.schedule_revision-1+(i.invited_revision-1)::bigint*2147483648)::double precision,
    'participants',CASE WHEN e.organizer_id=public.app_user_id() THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',a.user_id,'name',n.name,'access',a.access) ORDER BY n.name,a.user_id)
      FROM public.meeting_participants a JOIN public.identities n ON n.id=a.user_id
      WHERE a.workspace_id=m.workspace_id AND a.meeting_id=m.id AND a.user_id<>e.organizer_id
        AND public.meeting_member_eligible(m.workspace_id,a.user_id,e.project_id)), '[]') END)
  FROM public.meetings m JOIN public.calendar_events e USING (workspace_id,id)
  JOIN public.identities h ON h.id=e.organizer_id
  JOIN public.meeting_participants p ON p.workspace_id=m.workspace_id AND p.meeting_id=m.id AND p.user_id=public.app_user_id()
  JOIN public.calendar_invitations i ON i.workspace_id=m.workspace_id AND i.event_id=m.id AND i.user_id=p.user_id
  WHERE m.workspace_id=target AND m.id=meeting AND public.permitted_workspace(target) AND public.meeting_enabled(target)
    AND public.meeting_member_eligible(target,p.user_id,e.project_id)
$$;

CREATE FUNCTION read_meetings(target uuid, meeting uuid, after_start timestamptz, after_id uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT payload.value
  FROM public.meetings m JOIN public.calendar_events e USING (workspace_id,id)
  CROSS JOIN LATERAL (SELECT public.meeting_payload(target,m.id) AS value) payload
  WHERE m.workspace_id=target AND (meeting IS NULL OR m.id=meeting) AND payload.value IS NOT NULL
    AND (after_start IS NULL OR (e.starts_at,m.id)<(after_start,after_id))
  ORDER BY e.starts_at DESC,m.id DESC LIMIT 51
$$;

CREATE FUNCTION meeting_roster(target uuid, project uuid, search text, after_id uuid)
RETURNS TABLE(id uuid,name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT i.id,i.name FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
  WHERE m.workspace_id=target AND public.permitted_workspace(target) AND public.meeting_enabled(target)
    AND public.meeting_member_eligible(target,public.app_user_id(),project)
    AND (CASE WHEN project IS NULL THEN public.can_publish_workspace_event(target) AND public.can_read_workspace_members(target)
      ELSE public.project_manager(target,project) END)
    AND i.id<>public.app_user_id() AND (after_id IS NULL OR i.id>after_id)
    AND strpos(lower(i.name),lower(search))>0 AND public.meeting_member_eligible(target,i.id,project)
  ORDER BY i.id LIMIT 51
$$;

CREATE FUNCTION save_meeting(target uuid, meeting uuid, expected integer, title text, agenda text, project uuid,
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

CREATE FUNCTION change_meeting(target uuid, meeting uuid, expected integer, command text, member uuid) RETURNS jsonb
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

CREATE FUNCTION request_meeting_access(target uuid, meeting uuid, token_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); state record; media_id uuid;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE OR NOT public.meeting_enabled(target) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meetings unavailable';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || meeting::text,7342));
  SELECT m.state,e.ends_at,e.organizer_id,p.access INTO state
    FROM public.meetings m JOIN public.calendar_events e USING (workspace_id,id)
    JOIN public.meeting_participants p ON p.workspace_id=m.workspace_id AND p.meeting_id=m.id AND p.user_id=actor
    JOIN public.calendar_invitations i ON i.workspace_id=m.workspace_id AND i.event_id=m.id AND i.user_id=actor
    WHERE m.workspace_id=target AND m.id=meeting AND NOT e.cancelled
      AND public.meeting_member_eligible(target,actor,e.project_id)
      AND EXISTS (SELECT FROM public.sessions s WHERE s.digest=token_digest AND s.user_id=actor
        AND s.expires_at>clock_timestamp() AND s.last_active_at>clock_timestamp()-interval '30 minutes');
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Meeting unavailable'; END IF;
  IF state.access='removed' AND state.organizer_id<>actor THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meeting access revoked'; END IF;
  IF state.state<>'live' OR state.ends_at<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Room unavailable';
  END IF;
  IF state.organizer_id<>actor AND state.access<>'admitted' THEN
    UPDATE public.meeting_participants SET access='waiting' WHERE workspace_id=target AND meeting_id=meeting AND user_id=actor;
    RETURN jsonb_build_object('status','waiting');
  END IF;
  SELECT s.id INTO media_id FROM public.meeting_room_sessions s
    WHERE s.workspace_id=target AND s.meeting_id=meeting AND s.user_id=actor
      AND s.session_digest=token_digest AND s.left_at IS NULL;
  IF media_id IS NULL THEN
    UPDATE public.meeting_room_sessions SET left_at=clock_timestamp()
      WHERE workspace_id=target AND meeting_id=meeting AND user_id=actor AND left_at IS NULL;
    INSERT INTO public.meeting_room_sessions(workspace_id,meeting_id,user_id,session_digest)
      VALUES(target,meeting,actor,token_digest) RETURNING id INTO media_id;
  END IF;
  RETURN jsonb_build_object('status','admitted','media_id',media_id);
END $$;

CREATE FUNCTION leave_meeting_room(target uuid, meeting uuid, token_digest text) RETURNS uuid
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

CREATE FUNCTION meeting_media_allowed(meeting uuid, media uuid, token_digest text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public
  SET app.user_id='' SET app.workspace_id='' AS $$
DECLARE scope record;
BEGIN
  SELECT s.workspace_id,s.user_id INTO scope FROM public.meeting_room_sessions s
    WHERE s.id=media AND s.meeting_id=meeting AND s.session_digest=token_digest AND s.left_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM set_config('app.user_id',scope.user_id::text,true);
  PERFORM set_config('app.workspace_id',scope.workspace_id::text,true);
  RETURN EXISTS (
    SELECT FROM public.meeting_room_sessions s
    JOIN public.meetings m ON m.workspace_id=s.workspace_id AND m.id=s.meeting_id
    JOIN public.calendar_events e ON e.workspace_id=m.workspace_id AND e.id=m.id
    JOIN public.meeting_participants p ON p.workspace_id=s.workspace_id AND p.meeting_id=s.meeting_id AND p.user_id=s.user_id
    JOIN public.calendar_invitations i ON i.workspace_id=s.workspace_id AND i.event_id=m.id AND i.user_id=s.user_id
    JOIN public.sessions a ON a.digest=s.session_digest AND a.user_id=s.user_id
    WHERE s.id=media AND s.meeting_id=meeting AND s.session_digest=token_digest AND s.left_at IS NULL
      AND public.meeting_enabled(m.workspace_id) AND public.meeting_member_eligible(m.workspace_id,s.user_id,e.project_id)
      AND (p.access='admitted' OR e.organizer_id=s.user_id) AND m.state='live'
      AND NOT e.cancelled AND e.ends_at>statement_timestamp()
      AND a.expires_at>statement_timestamp() AND a.last_active_at>statement_timestamp()-interval '30 minutes'
  );
END $$;

CREATE FUNCTION mark_meeting_joined(meeting uuid, media uuid, token_digest text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  UPDATE public.meeting_room_sessions s SET joined_at=coalesce(joined_at,clock_timestamp())
  WHERE s.meeting_id=meeting AND s.id=media AND s.session_digest=token_digest
    AND public.meeting_media_allowed(meeting,media,token_digest)
$$;

REVOKE ALL ON FUNCTION meeting_enabled(uuid),meeting_member_eligible(uuid,uuid,uuid),meeting_payload(uuid,uuid),
  read_meetings(uuid,uuid,timestamptz,uuid),meeting_roster(uuid,uuid,text,uuid),
  save_meeting(uuid,uuid,integer,text,text,uuid,timestamptz,timestamptz,text,uuid[]),
  change_meeting(uuid,uuid,integer,text,uuid),request_meeting_access(uuid,uuid,text),
  leave_meeting_room(uuid,uuid,text),meeting_media_allowed(uuid,uuid,text),mark_meeting_joined(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION meeting_enabled(uuid),read_meetings(uuid,uuid,timestamptz,uuid),meeting_roster(uuid,uuid,text,uuid),
  save_meeting(uuid,uuid,integer,text,text,uuid,timestamptz,timestamptz,text,uuid[]),
  change_meeting(uuid,uuid,integer,text,uuid),request_meeting_access(uuid,uuid,text),
  leave_meeting_room(uuid,uuid,text),meeting_media_allowed(uuid,uuid,text),mark_meeting_joined(uuid,uuid,text) TO dashboard_runtime;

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
  CASE WHEN e.meeting_only THEN e.id END AS meeting_id
FROM calendar_events e LEFT JOIN calendar_invitations i
  ON i.workspace_id=e.workspace_id AND i.event_id=e.id AND i.user_id=app_user_id() AND NOT e.personal
WHERE e.project_id IS NULL OR i.user_id IS NOT NULL;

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
