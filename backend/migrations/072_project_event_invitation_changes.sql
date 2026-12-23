ALTER TABLE calendar_invitations ADD COLUMN invited_revision integer NOT NULL DEFAULT 1
  CHECK (invited_revision > 0);

-- The Calendar command can inspect invitations without granting roster-wide table reads.
CREATE POLICY calendar_organizer_command_event ON calendar_events FOR SELECT TO CURRENT_USER
  USING (organizer_id=app_user_id());
CREATE POLICY calendar_invitation_command ON calendar_invitations TO CURRENT_USER USING (true);
DROP POLICY invite_team ON calendar_invitations;

CREATE FUNCTION organize_project_calendar_event(target uuid, event_id uuid) RETURNS public.calendar_events
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE event public.calendar_events%ROWTYPE;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE
    OR public.workspace_module_enabled(target,'calendar') IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar access denied';
  END IF;
  SELECT e.* INTO event FROM public.calendar_events e WHERE e.workspace_id=target AND e.id=event_id;
  IF NOT FOUND OR event.project_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Project event unavailable';
  END IF;
  IF event.organizer_id<>public.app_user_id() OR NOT public.project_manager(target,event.project_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Only the current organizer can manage invitations';
  END IF;
  RETURN event;
END $$;

CREATE FUNCTION active_calendar_project_roster(target uuid, project uuid)
RETURNS TABLE(id uuid,name text)
LANGUAGE sql SET search_path=pg_catalog,public AS $$
  SELECT pm.user_id,i.name FROM public.project_members pm
  JOIN public.identities i ON i.id=pm.user_id AND i.enabled
  WHERE pm.workspace_id=target AND pm.project_id=project
    AND public.active_workspace_member(pm.user_id,target)
  FOR SHARE OF i
$$;

CREATE FUNCTION list_project_calendar_invitees(target uuid, event_id uuid)
RETURNS TABLE(id uuid,name text,organizer boolean,invited boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE event public.calendar_events%ROWTYPE;
BEGIN
  event := public.organize_project_calendar_event(target,event_id);
  IF NOT EXISTS (SELECT FROM public.calendar_invitations i
    WHERE i.workspace_id=target AND i.event_id=event.id AND i.user_id=event.organizer_id) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Project event unavailable';
  END IF;
  IF event.cancelled THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Event is cancelled';
  END IF;
  RETURN QUERY SELECT p.id,p.name,p.id=event.organizer_id,
    EXISTS (SELECT FROM public.calendar_invitations i
      WHERE i.workspace_id=target AND i.event_id=event.id AND i.user_id=p.id)
  FROM public.active_calendar_project_roster(target,event.project_id) p ORDER BY p.name,p.id;
END $$;

CREATE FUNCTION save_project_calendar_invitees(
  target uuid, event_id uuid, next_invitees uuid[], expected_revision integer,
  next_title text, next_description text, next_day date, next_start timestamptz,
  next_end timestamptz, next_zone text
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE event public.calendar_events%ROWTYPE;
        invitees uuid[];
        previous_invitees uuid[];
        next_revision integer;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || event_id::text,7342));
  event := public.organize_project_calendar_event(target,event_id);
  IF event.cancelled THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Event is cancelled';
  END IF;
  IF coalesce(array_ndims(next_invitees),1)<>1 OR array_position(next_invitees,NULL) IS NOT NULL
    OR (expected_revision IS NOT NULL AND next_invitees IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid project participants';
  END IF;

  SELECT ARRAY(SELECT DISTINCT id FROM unnest(next_invitees || event.organizer_id) id ORDER BY id)
    INTO invitees;
  SELECT ARRAY(SELECT i.user_id FROM public.calendar_invitations i
    WHERE i.workspace_id=target AND i.event_id=event.id ORDER BY i.user_id) INTO previous_invitees;

  IF expected_revision IS NULL THEN
    -- Initial invitations are issued in the same transaction as the event insert.
    IF event.revision<>1 OR cardinality(previous_invitees)>0 OR NOT EXISTS (
      SELECT FROM public.calendar_events e WHERE e.workspace_id=target AND e.id=event.id
        AND e.xmin=pg_current_xact_id()::xid
    ) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Event already has invitations';
    END IF;
    IF next_invitees IS NULL THEN
      SELECT ARRAY(SELECT p.id FROM public.active_calendar_project_roster(target,event.project_id) p ORDER BY p.id)
        INTO invitees;
    END IF;
    next_revision := 1;
  ELSE
    IF NOT event.organizer_id=ANY(previous_invitees) THEN
      RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Project event unavailable';
    END IF;
    IF previous_invitees=invitees AND
      ROW(event.title,event.description,event.event_day,event.starts_at,event.ends_at,event.time_zone)
      IS NOT DISTINCT FROM ROW(next_title,next_description,next_day,next_start,next_end,next_zone) THEN
      RETURN event.revision;
    END IF;
    IF event.revision<>expected_revision OR event.revision=2147483647 THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Event version changed';
    END IF;
    next_revision := event.revision+1;
    -- A late invitation has its own RSVP version range in the public integer token.
    IF next_revision>4194304 AND NOT invitees <@ previous_invitees THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Invitation version limit reached';
    END IF;
  END IF;

  IF (SELECT count(*) FROM public.active_calendar_project_roster(target,event.project_id) p
    WHERE p.id=ANY(invitees))<>cardinality(invitees) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid project participants';
  END IF;
  IF expected_revision IS NOT NULL THEN
    UPDATE public.calendar_events e SET title=next_title,description=next_description,event_day=next_day,
      starts_at=next_start,ends_at=next_end,time_zone=next_zone
    WHERE e.workspace_id=target AND e.id=event.id AND e.revision=expected_revision;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Event version changed';
    END IF;
    DELETE FROM public.calendar_invitations i WHERE i.workspace_id=target AND i.event_id=event.id
      AND NOT i.user_id=ANY(invitees);
  END IF;
  INSERT INTO public.calendar_invitations(workspace_id,project_id,event_id,user_id,invited_revision)
  SELECT target,event.project_id,event.id,id,next_revision FROM unnest(invitees) id
  WHERE NOT id=ANY(previous_invitees);
  RETURN next_revision;
END $$;

REVOKE ALL ON FUNCTION organize_project_calendar_event(uuid,uuid),active_calendar_project_roster(uuid,uuid),
  list_project_calendar_invitees(uuid,uuid),
  save_project_calendar_invitees(uuid,uuid,uuid[],integer,text,text,date,timestamptz,timestamptz,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_project_calendar_invitees(uuid,uuid),
  save_project_calendar_invitees(uuid,uuid,uuid[],integer,text,text,date,timestamptz,timestamptz,text) TO dashboard_runtime;

CREATE OR REPLACE VIEW calendar_entries WITH (security_invoker=true) AS
SELECT e.workspace_id,e.id,e.project_id,e.title,e.description,coalesce(e.event_day,e.starts_at::date) AS event_day,e.cancelled,
  e.revision AS event_version,e.changed_by,e.changed_at,i.read_revision,
  CASE WHEN i.user_id IS NULL THEN NULL WHEN i.answered_schedule=e.schedule_revision THEN i.response ELSE 'pending' END AS response,
  (i.version + e.schedule_revision - 1) AS version,
  e.starts_at,e.ends_at,e.time_zone,coalesce(e.event_day,(e.ends_at - interval '1 microsecond')::date) AS last_day,
  CASE WHEN e.personal THEN 'personal' WHEN e.project_id IS NULL THEN 'workspace' ELSE 'project' END AS visibility,
  CASE WHEN e.personal THEN e.organizer_id=app_user_id()
    WHEN e.project_id IS NULL THEN e.organizer_id=app_user_id() AND can_publish_workspace_event(e.workspace_id)
    ELSE project_manager(e.workspace_id,e.project_id) END AS can_edit,
  i.invited_revision,
  (e.project_id IS NOT NULL AND e.organizer_id=app_user_id() AND project_manager(e.workspace_id,e.project_id)) AS can_manage_participants,
  (i.version::bigint + e.schedule_revision-1 + (i.invited_revision-1)::bigint*2147483648)::double precision AS rsvp_version
FROM calendar_events e LEFT JOIN calendar_invitations i
  ON i.workspace_id=e.workspace_id AND i.event_id=e.id AND i.user_id=app_user_id() AND NOT e.personal
WHERE e.project_id IS NULL OR i.user_id IS NOT NULL;

ALTER POLICY notice_reader ON calendar_notices USING (
  calendar_notices_enabled() AND actor_id<>app_user_id() AND EXISTS (
    SELECT FROM calendar_entries e WHERE e.workspace_id=calendar_notices.workspace_id
      AND e.id=calendar_notices.event_id AND calendar_notices.revision>=e.invited_revision
  )
);
