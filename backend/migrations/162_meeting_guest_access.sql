CREATE TABLE workspace_meeting_guest_access (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE
);
ALTER TABLE workspace_meeting_guest_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_meeting_guest_access FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_meeting_guest_access ON workspace_meeting_guest_access TO CURRENT_USER USING(true);

CREATE TABLE meeting_guest_invitations (
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  id uuid NOT NULL UNIQUE,
  label text NOT NULL CHECK(length(btrim(label)) BETWEEN 1 AND 80),
  host_id uuid NOT NULL,
  token_digest text NOT NULL UNIQUE CHECK(token_digest ~ '^[0-9a-f]{64}$'),
  session_digest text UNIQUE CHECK(session_digest ~ '^[0-9a-f]{64}$'),
  access text NOT NULL DEFAULT 'invited' CHECK(access IN ('invited','waiting','admitted','revoked')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,meeting_id,id),
  FOREIGN KEY(workspace_id,meeting_id) REFERENCES meetings,
  FOREIGN KEY(workspace_id,host_id) REFERENCES memberships,
  CHECK(access IN ('invited','revoked') OR session_digest IS NOT NULL),
  CHECK(expires_at>created_at)
);
ALTER TABLE meeting_guest_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_guest_invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY manage_meeting_guest_invitations ON meeting_guest_invitations TO CURRENT_USER USING(true);
CREATE INDEX meeting_guest_reconciliation ON meeting_guest_invitations(expires_at,id) WHERE access='admitted';

CREATE FUNCTION meeting_guest_host(target uuid,room uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND public.meeting_enabled(target) AND EXISTS(
    SELECT FROM public.meetings m JOIN public.calendar_events e USING(workspace_id,id)
    WHERE (m.workspace_id,m.id)=(target,room) AND e.organizer_id=public.app_user_id()
      AND public.meeting_member_eligible(target,e.organizer_id,e.project_id)
  )
$$;

CREATE FUNCTION read_meeting_guests(target uuid,room uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb; enabled boolean;
BEGIN
  IF NOT public.meeting_guest_host(target,room) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Meeting unavailable';
  END IF;
  SELECT EXISTS(
    SELECT FROM public.workspace_meeting_guest_access c JOIN public.meetings m USING(workspace_id)
    WHERE (m.workspace_id,m.id)=(target,room) AND NOT m.e2ee
  ) INTO enabled;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'label',g.label,'expires_at',g.expires_at,'access',
    CASE WHEN g.expires_at<=clock_timestamp() AND g.access<>'revoked' THEN 'expired' ELSE g.access END)
    ORDER BY g.created_at DESC,g.id),'[]') INTO result
  FROM (SELECT * FROM public.meeting_guest_invitations WHERE (workspace_id,meeting_id)=(target,room)
    ORDER BY created_at DESC,id LIMIT 100) g;
  RETURN jsonb_build_object('enabled',enabled,'items',result);
END $$;

CREATE FUNCTION create_meeting_guest_invitation(target uuid,room uuid,session_token text,guest uuid,
  guest_label text,invitation_digest text,lifetime integer) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE expiry timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  IF NOT public.meeting_guest_host(target,room) OR NOT EXISTS(
    SELECT FROM public.workspace_meeting_guest_access WHERE workspace_id=target
  ) THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Guest invitations unavailable'; END IF;
  PERFORM public.require_workspace_module_mfa(session_token);
  SELECT least(clock_timestamp()+make_interval(mins=>lifetime),e.ends_at) INTO expiry
  FROM public.meetings m JOIN public.calendar_events e USING(workspace_id,id)
  WHERE (m.workspace_id,m.id)=(target,room) AND m.state IN ('scheduled','live') AND NOT m.e2ee;
  IF expiry IS NULL OR expiry<=clock_timestamp() OR lifetime NOT BETWEEN 5 AND 10080
    OR (SELECT count(*) FROM public.meeting_guest_invitations WHERE (workspace_id,meeting_id)=(target,room))>=100
    THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Guest invitation unavailable'; END IF;
  INSERT INTO public.meeting_guest_invitations(workspace_id,meeting_id,id,label,host_id,token_digest,expires_at)
    VALUES(target,room,guest,guest_label,public.app_user_id(),invitation_digest,expiry);
  RETURN expiry;
END $$;

CREATE FUNCTION guest_calendar_scope(target uuid,room uuid,host uuid,live boolean)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,public
  SET app.user_id='' SET app.workspace_id='' AS $$
BEGIN
  PERFORM set_config('app.user_id',host::text,true);
  PERFORM set_config('app.workspace_id',target::text,true);
  RETURN public.meeting_enabled(target) AND EXISTS(
    SELECT FROM public.meetings m JOIN public.calendar_events e USING(workspace_id,id)
    JOIN public.workspace_meeting_guest_access c USING(workspace_id)
    WHERE (m.workspace_id,m.id)=(target,room) AND e.organizer_id=host
      AND public.meeting_member_eligible(target,host,e.project_id)
      AND NOT m.e2ee AND e.ends_at>statement_timestamp()
      AND (m.state='live' OR (NOT live AND m.state='scheduled'))
  );
END $$;

CREATE FUNCTION redeem_meeting_guest(invitation_digest text,guest_session_digest text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH redeemed AS (
    UPDATE public.meeting_guest_invitations g SET session_digest=guest_session_digest,access='waiting'
    WHERE g.token_digest=invitation_digest AND g.access='invited' AND g.expires_at>clock_timestamp()
      AND public.guest_calendar_scope(g.workspace_id,g.meeting_id,g.host_id,false)
    RETURNING g.id
  ) SELECT EXISTS(SELECT FROM redeemed)
$$;

CREATE FUNCTION available_meeting_guest_sessions(guest_session_digest text)
RETURNS TABLE(id uuid,meeting_id uuid,label text,access text)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT g.id,g.meeting_id,g.label,g.access FROM public.meeting_guest_invitations g
  WHERE g.session_digest=guest_session_digest AND g.access IN ('waiting','admitted')
    AND g.expires_at>statement_timestamp()
    AND public.guest_calendar_scope(g.workspace_id,g.meeting_id,g.host_id,g.access='admitted')
$$;

CREATE FUNCTION read_meeting_guest(guest_session_digest text)
RETURNS TABLE(id uuid,meeting_id uuid,label text,access text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT * FROM public.available_meeting_guest_sessions(guest_session_digest)
$$;

CREATE FUNCTION meeting_guest_media_allowed(room uuid,media uuid,guest_session_digest text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS(SELECT FROM public.available_meeting_guest_sessions(guest_session_digest) g
    WHERE g.meeting_id=room AND g.id=media AND g.access='admitted')
$$;

CREATE FUNCTION change_meeting_guest(target uuid,room uuid,guest uuid,command text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  IF NOT public.meeting_guest_host(target,room) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Meeting unavailable';
  END IF;
  IF command='revoke' THEN
    UPDATE public.meeting_guest_invitations SET access='revoked'
      WHERE (workspace_id,meeting_id,id)=(target,room,guest) AND access<>'revoked';
    RETURN;
  END IF;
  IF command<>'admit' OR NOT EXISTS(
    SELECT FROM public.meetings m JOIN public.calendar_events e USING(workspace_id,id)
    JOIN public.workspace_meeting_guest_access c USING(workspace_id)
    WHERE (m.workspace_id,m.id)=(target,room) AND m.state='live' AND NOT m.e2ee AND e.ends_at>clock_timestamp()
  ) THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Guest admission unavailable'; END IF;
  IF (SELECT count(*) FROM public.meeting_participants WHERE (workspace_id,meeting_id)=(target,room))+
    (SELECT count(*) FROM public.meeting_guest_invitations WHERE (workspace_id,meeting_id)=(target,room)
      AND access='admitted' AND expires_at>clock_timestamp())>=50
    THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting capacity reached'; END IF;
  UPDATE public.meeting_guest_invitations SET access='admitted'
    WHERE (workspace_id,meeting_id,id)=(target,room,guest) AND access='waiting' AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Guest state changed'; END IF;
END $$;

CREATE FUNCTION enqueue_guest_media_removal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO public.meeting_media_jobs(workspace_id,meeting_id,participant_id)
    VALUES(OLD.workspace_id,OLD.meeting_id,OLD.id) ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER remove_meeting_guest_media AFTER UPDATE OF access ON meeting_guest_invitations
  FOR EACH ROW WHEN (OLD.access='admitted' AND NEW.access='revoked')
  EXECUTE FUNCTION enqueue_guest_media_removal();

CREATE OR REPLACE FUNCTION reconcile_meeting_media_sessions() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE closed integer; guests_closed integer;
BEGIN
  PERFORM public.require_meeting_media_worker();
  WITH revoked AS (
    SELECT s.id FROM public.meeting_room_sessions s
    WHERE s.left_at IS NULL AND NOT public.meeting_media_allowed(s.meeting_id,s.id,s.session_digest)
    ORDER BY s.issued_at,s.id LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.meeting_room_sessions s SET left_at=clock_timestamp()
  FROM revoked WHERE s.id=revoked.id;
  GET DIAGNOSTICS closed=ROW_COUNT;
  WITH revoked AS (
    SELECT g.id FROM public.meeting_guest_invitations g
    WHERE g.access='admitted' AND NOT public.meeting_guest_media_allowed(g.meeting_id,g.id,g.session_digest)
    ORDER BY g.expires_at,g.id LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.meeting_guest_invitations g SET access='revoked' FROM revoked WHERE g.id=revoked.id;
  GET DIAGNOSTICS guests_closed=ROW_COUNT;
  RETURN closed+guests_closed;
END $$;

REVOKE ALL ON FUNCTION meeting_guest_host(uuid,uuid),read_meeting_guests(uuid,uuid),
  create_meeting_guest_invitation(uuid,uuid,text,uuid,text,text,integer),redeem_meeting_guest(text,text),
  guest_calendar_scope(uuid,uuid,uuid,boolean),available_meeting_guest_sessions(text),read_meeting_guest(text),meeting_guest_media_allowed(uuid,uuid,text),
  change_meeting_guest(uuid,uuid,uuid,text),enqueue_guest_media_removal() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_meeting_guests(uuid,uuid),create_meeting_guest_invitation(uuid,uuid,text,uuid,text,text,integer),
  redeem_meeting_guest(text,text),read_meeting_guest(text),meeting_guest_media_allowed(uuid,uuid,text),
  change_meeting_guest(uuid,uuid,uuid,text) TO dashboard_runtime;
