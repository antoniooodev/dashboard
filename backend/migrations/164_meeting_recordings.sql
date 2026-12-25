CREATE TABLE workspace_meeting_capture_policies (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
  retention_days integer NOT NULL CHECK(retention_days BETWEEN 1 AND 36500),
  transcription_allowed boolean NOT NULL DEFAULT false,
  notice text NOT NULL CHECK(length(btrim(notice)) BETWEEN 1 AND 2000)
);

CREATE TABLE meeting_capture_consents (
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  user_id uuid NOT NULL,
  consented_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  consented_notice text NOT NULL,
  consented_transcription boolean NOT NULL,
  PRIMARY KEY(workspace_id,meeting_id,user_id),
  FOREIGN KEY(workspace_id,meeting_id) REFERENCES meetings,
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships
);

CREATE TABLE meeting_recordings (
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  host_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','recording','stopping','ready','failed','expired')),
  transcription_state text NOT NULL CHECK(transcription_state IN ('off','queued','ready','failed','expired')),
  provider_id text,
  transcript text CHECK(length(transcript)<=128000),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  policy_notice text NOT NULL,
  expires_at timestamptz NOT NULL,
  next_check timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,meeting_id),
  FOREIGN KEY(workspace_id,meeting_id) REFERENCES meetings,
  FOREIGN KEY(workspace_id,host_id) REFERENCES memberships
);

ALTER TABLE workspace_meeting_capture_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_meeting_capture_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_meeting_capture ON workspace_meeting_capture_policies TO CURRENT_USER USING(true);
ALTER TABLE meeting_capture_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_capture_consents FORCE ROW LEVEL SECURITY;
CREATE POLICY manage_capture_consents ON meeting_capture_consents TO CURRENT_USER USING(true);
ALTER TABLE meeting_recordings ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_recordings FORCE ROW LEVEL SECURITY;
CREATE POLICY manage_meeting_recordings ON meeting_recordings TO CURRENT_USER USING(true);
CREATE INDEX meeting_recordings_due ON meeting_recordings(next_check,id) WHERE state<>'expired';

CREATE FUNCTION recording_blocks_guest(target uuid,room uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS(SELECT FROM public.meeting_recordings r
    WHERE (r.workspace_id,r.meeting_id)=(target,room) AND r.state IN ('queued','recording','stopping'))
$$;

CREATE FUNCTION meeting_guest_capture_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.access IN ('waiting','admitted') AND public.recording_blocks_guest(NEW.workspace_id,NEW.meeting_id) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER block_guest_during_capture BEFORE UPDATE OF access ON meeting_guest_invitations
  FOR EACH ROW EXECUTE FUNCTION meeting_guest_capture_guard();

CREATE FUNCTION meeting_capture_scope(target uuid,room uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE disclosure jsonb;
BEGIN
  disclosure:=public.meeting_payload(target,room);
  IF disclosure IS NULL OR disclosure->>'access'='removed' THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Meeting unavailable';
  END IF;
  RETURN (disclosure->>'host')::boolean;
END $$;

CREATE FUNCTION read_meeting_capture(target uuid,room uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE host boolean; result jsonb;
BEGIN
  host:=public.meeting_capture_scope(target,room);
  SELECT jsonb_build_object('notice',p.notice,'transcription_allowed',p.transcription_allowed,
    'recording_available',NOT m.e2ee AND p.workspace_id IS NOT NULL AND m.state='live',
    'host',host,'consented',EXISTS(SELECT FROM public.meeting_capture_consents c
      WHERE (c.workspace_id,c.meeting_id,c.user_id)=(target,room,public.app_user_id())
      AND c.consented_notice=p.notice AND (NOT p.transcription_allowed OR c.consented_transcription)),
    'state',CASE WHEN r.expires_at<=clock_timestamp() THEN 'expired' ELSE r.state END,
    'transcription_state',CASE WHEN host AND r.expires_at>clock_timestamp() THEN r.transcription_state END,
    'transcript',CASE WHEN host AND r.expires_at>clock_timestamp() THEN r.transcript END)
  INTO result FROM public.meetings m
  LEFT JOIN public.workspace_meeting_capture_policies p ON p.workspace_id=m.workspace_id
  LEFT JOIN public.meeting_recordings r ON (r.workspace_id,r.meeting_id)=(m.workspace_id,m.id)
  WHERE (m.workspace_id,m.id)=(target,room);
  RETURN result;
END $$;

CREATE FUNCTION consent_to_meeting_capture(target uuid,room uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  PERFORM public.meeting_capture_scope(target,room);
  IF NOT EXISTS(SELECT FROM public.meetings m JOIN public.workspace_meeting_capture_policies p USING(workspace_id)
    WHERE (m.workspace_id,m.id)=(target,room) AND m.state='live' AND NOT m.e2ee) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Capture consent unavailable';
  END IF;
  INSERT INTO public.meeting_capture_consents(workspace_id,meeting_id,user_id,consented_notice,consented_transcription)
    SELECT target,room,public.app_user_id(),p.notice,p.transcription_allowed FROM public.workspace_meeting_capture_policies p
    WHERE p.workspace_id=target
    ON CONFLICT(workspace_id,meeting_id,user_id) DO UPDATE SET consented_at=clock_timestamp(),
      consented_notice=excluded.consented_notice,consented_transcription=excluded.consented_transcription;
END $$;

CREATE FUNCTION change_meeting_capture(target uuid,room uuid,command text,wants_transcript boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE policy public.workspace_meeting_capture_policies%ROWTYPE; minutes_ends timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  IF NOT public.meeting_capture_scope(target,room) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meeting host required';
  END IF;
  IF command='stop' THEN
    UPDATE public.meeting_recordings SET state='stopping',next_check=clock_timestamp()
      WHERE (workspace_id,meeting_id)=(target,room) AND state IN ('queued','recording');
    RETURN;
  END IF;
  SELECT e.ends_at INTO minutes_ends FROM public.meetings m JOIN public.calendar_events e USING(workspace_id,id)
    WHERE (m.workspace_id,m.id)=(target,room) AND m.state='live' AND NOT m.e2ee AND e.ends_at>clock_timestamp();
  SELECT * INTO policy FROM public.workspace_meeting_capture_policies p WHERE p.workspace_id=target;
  IF command<>'start' OR minutes_ends IS NULL OR policy.workspace_id IS NULL
    OR (wants_transcript AND NOT policy.transcription_allowed)
    OR EXISTS (SELECT FROM public.meeting_guest_invitations g WHERE (g.workspace_id,g.meeting_id)=(target,room)
      AND g.access IN ('waiting','admitted') AND g.expires_at>clock_timestamp())
    OR EXISTS (SELECT FROM public.meeting_participants p
      WHERE (p.workspace_id,p.meeting_id)=(target,room)
        AND (p.access='admitted' OR p.user_id=public.app_user_id())
        AND NOT EXISTS(SELECT FROM public.meeting_capture_consents c
          WHERE (c.workspace_id,c.meeting_id,c.user_id)=(target,room,p.user_id)
          AND c.consented_notice=policy.notice AND (NOT wants_transcript OR c.consented_transcription))) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Capture policy or participant consent incomplete';
  END IF;

  INSERT INTO public.meeting_recordings(workspace_id,meeting_id,host_id,expires_at,transcription_state,policy_notice)
    VALUES(target,room,public.app_user_id(),minutes_ends+make_interval(days=>policy.retention_days),
      CASE WHEN wants_transcript THEN 'queued' ELSE 'off' END,policy.notice)
    ON CONFLICT(workspace_id,meeting_id) DO NOTHING;
END $$;

CREATE FUNCTION meeting_recording_download(target uuid,room uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result uuid;
BEGIN
  IF NOT public.meeting_capture_scope(target,room) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meeting host required';
  END IF;
  SELECT id INTO result FROM public.meeting_recordings WHERE (workspace_id,meeting_id)=(target,room)
    AND state='ready' AND expires_at>clock_timestamp();
  RETURN result;
END $$;

CREATE FUNCTION meeting_capture_live(target uuid,room uuid,host uuid,notice text,transcription boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,public
  SET app.user_id='' SET app.workspace_id='' AS $$
BEGIN
  PERFORM set_config('app.user_id',host::text,true);
  PERFORM set_config('app.workspace_id',target::text,true);
  RETURN public.meeting_enabled(target) AND EXISTS(
    SELECT FROM public.meetings m JOIN public.calendar_events e USING(workspace_id,id)
    JOIN public.workspace_meeting_capture_policies p USING(workspace_id)
    WHERE (m.workspace_id,m.id)=(target,room) AND e.organizer_id=host
      AND public.meeting_member_eligible(target,host,e.project_id)
      AND p.notice=meeting_capture_live.notice AND (NOT transcription OR p.transcription_allowed)
      AND NOT m.e2ee AND m.state='live' AND e.ends_at>statement_timestamp()
  );
END $$;

CREATE FUNCTION lock_next_meeting_capture()
RETURNS TABLE(id uuid,workspace_id uuid,meeting_id uuid,state text,provider_id text,transcription_state text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_meeting_media_worker();
  RETURN QUERY
  SELECT r.id,r.workspace_id,r.meeting_id,
    CASE WHEN r.state IN ('queued','recording','stopping') AND (r.state='stopping' OR
      NOT public.meeting_capture_live(r.workspace_id,r.meeting_id,r.host_id,r.policy_notice,r.transcription_state<>'off')) THEN 'stopping'
      WHEN r.expires_at<=clock_timestamp() AND r.state IN ('ready','failed') THEN 'purge'
      ELSE r.state END,
    r.provider_id,r.transcription_state
  FROM public.meeting_recordings r
  WHERE r.next_check<=clock_timestamp() AND
    (r.state IN ('queued','recording','stopping') OR
      (r.state='ready' AND r.transcription_state='queued') OR
      (r.state IN ('ready','failed') AND r.expires_at<=clock_timestamp()))
  ORDER BY r.next_check,r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED;
END $$;

CREATE FUNCTION finish_meeting_capture(recording uuid,outcome text,provider text,transcription text,transcript_text text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_meeting_media_worker();
  UPDATE public.meeting_recordings r SET state=outcome,provider_id=coalesce(provider,r.provider_id),
    transcription_state=coalesce(transcription,r.transcription_state),
    transcript=CASE WHEN outcome='expired' THEN NULL ELSE coalesce(transcript_text,r.transcript) END,
    next_check=clock_timestamp()+interval '10 seconds' WHERE r.id=recording;
END $$;

CREATE OR REPLACE FUNCTION request_meeting_access(target uuid, meeting uuid, token_digest text) RETURNS jsonb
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
  IF public.recording_blocks_guest(target,meeting) AND NOT EXISTS(
    SELECT FROM public.meeting_capture_consents c
    JOIN public.meeting_recordings r USING(workspace_id,meeting_id)
    WHERE (c.workspace_id,c.meeting_id,c.user_id)=(target,meeting,actor)
      AND c.consented_notice=r.policy_notice AND (r.transcription_state='off' OR c.consented_transcription)
  ) THEN RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Meeting recording consent required'; END IF;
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

CREATE FUNCTION defer_meeting_capture(recording uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_meeting_media_worker();
  UPDATE public.meeting_recordings SET next_check=clock_timestamp()+interval '30 seconds'
    WHERE id=recording AND next_check<=clock_timestamp();
END $$;

REVOKE ALL ON FUNCTION recording_blocks_guest(uuid,uuid),meeting_guest_capture_guard(),meeting_capture_scope(uuid,uuid),
  read_meeting_capture(uuid,uuid),consent_to_meeting_capture(uuid,uuid),change_meeting_capture(uuid,uuid,text,boolean),
  meeting_recording_download(uuid,uuid),meeting_capture_live(uuid,uuid,uuid,text,boolean),lock_next_meeting_capture(),finish_meeting_capture(uuid,text,text,text,text),defer_meeting_capture(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_meeting_capture(uuid,uuid),consent_to_meeting_capture(uuid,uuid),
  change_meeting_capture(uuid,uuid,text,boolean),meeting_recording_download(uuid,uuid) TO dashboard_runtime;
