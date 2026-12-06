CREATE TABLE meeting_media_worker_logins (
  login_name name PRIMARY KEY
);

CREATE TABLE meeting_media_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  participant_id uuid,
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_id uuid,
  lease_until timestamptz,
  UNIQUE NULLS NOT DISTINCT (workspace_id,meeting_id,participant_id),
  CHECK ((lease_id IS NULL) = (lease_until IS NULL))
);
CREATE INDEX meeting_media_jobs_ready ON meeting_media_jobs(available_at,id);

ALTER TABLE meeting_media_worker_logins ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_media_worker_logins FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_meeting_media_worker ON meeting_media_worker_logins TO CURRENT_USER USING (true);
ALTER TABLE meeting_media_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_media_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY maintain_meeting_media_jobs ON meeting_media_jobs TO CURRENT_USER USING (true);

CREATE FUNCTION enqueue_meeting_participant_removal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO public.meeting_media_jobs(workspace_id,meeting_id,participant_id)
  VALUES (OLD.workspace_id,OLD.meeting_id,OLD.id)
  ON CONFLICT DO NOTHING;
  RETURN OLD;
END $$;

CREATE TRIGGER meeting_session_ended_enqueue AFTER UPDATE OF left_at ON meeting_room_sessions
FOR EACH ROW WHEN (OLD.left_at IS NULL AND NEW.left_at IS NOT NULL)
EXECUTE FUNCTION enqueue_meeting_participant_removal();

CREATE TRIGGER meeting_session_removed_enqueue BEFORE DELETE ON meeting_room_sessions
FOR EACH ROW WHEN (OLD.left_at IS NULL)
EXECUTE FUNCTION enqueue_meeting_participant_removal();

CREATE FUNCTION enqueue_meeting_room_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO public.meeting_media_jobs(workspace_id,meeting_id) VALUES (OLD.workspace_id,OLD.id)
  ON CONFLICT DO NOTHING;
  RETURN OLD;
END $$;

CREATE TRIGGER meeting_ended_enqueue AFTER UPDATE OF state ON meetings
FOR EACH ROW WHEN (OLD.state = 'live' AND NEW.state = 'ended')
EXECUTE FUNCTION enqueue_meeting_room_closure();

CREATE TRIGGER meeting_deleted_enqueue BEFORE DELETE ON meetings
FOR EACH ROW WHEN (OLD.state = 'live')
EXECUTE FUNCTION enqueue_meeting_room_closure();

CREATE FUNCTION require_meeting_media_worker() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.meeting_media_worker_logins w JOIN pg_roles r ON r.rolname=w.login_name
    WHERE w.login_name=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls
      AND NOT pg_has_role(r.oid,'dashboard_runtime','MEMBER')
  ) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meeting media worker denied';
  END IF;
END $$;

CREATE INDEX meeting_room_sessions_reconciliation ON meeting_room_sessions(issued_at,id) WHERE left_at IS NULL;

CREATE FUNCTION reconcile_meeting_media_sessions() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE closed integer;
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
  RETURN closed;
END $$;

CREATE FUNCTION claim_meeting_media_job()
RETURNS TABLE(id uuid,workspace_id uuid,meeting_id uuid,participant_id uuid,lease_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_meeting_media_worker();
  RETURN QUERY
  WITH candidate AS (
    SELECT j.id FROM public.meeting_media_jobs j
    WHERE j.available_at<=statement_timestamp() AND
      (j.lease_until IS NULL OR j.lease_until<=statement_timestamp())
    ORDER BY j.available_at,j.id LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.meeting_media_jobs j
  SET lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '30 seconds',
    attempts=least(j.attempts,1000000000)+1
  FROM candidate WHERE j.id=candidate.id
  RETURNING j.id,j.workspace_id,j.meeting_id,j.participant_id,j.lease_id;
END $$;

CREATE FUNCTION finish_meeting_media_job(job uuid,lease uuid,succeeded boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_meeting_media_worker();
  IF succeeded IS TRUE THEN
    DELETE FROM public.meeting_media_jobs j
    WHERE j.id=job AND j.lease_id=lease AND j.lease_until>clock_timestamp();
  ELSE
    UPDATE public.meeting_media_jobs j
    SET lease_id=NULL,lease_until=NULL,
      available_at=clock_timestamp()+make_interval(secs=>least(60,1 << least(j.attempts-1,6)))
    WHERE j.id=job AND j.lease_id=lease AND j.lease_until>clock_timestamp();
  END IF;
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION enqueue_meeting_participant_removal(),enqueue_meeting_room_closure(),
  require_meeting_media_worker(),reconcile_meeting_media_sessions(),claim_meeting_media_job(),
  finish_meeting_media_job(uuid,uuid,boolean) FROM PUBLIC;
