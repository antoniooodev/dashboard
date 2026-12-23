ALTER TABLE memberships ADD COLUMN revoked_at timestamptz,
  ADD CONSTRAINT revoked_membership_inactive CHECK (revoked_at IS NULL OR NOT active);
ALTER TABLE workspace_membership_status_events ADD COLUMN revoked boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT revoked_membership_event_inactive CHECK (NOT revoked OR NOT active);

CREATE FUNCTION membership_status(is_active boolean,is_revoked boolean) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN is_revoked THEN 'revoked' WHEN is_active THEN 'active' ELSE 'suspended' END
$$;

CREATE OR REPLACE FUNCTION advance_membership_status_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='A revoked membership is terminal';
  END IF;
  NEW.status_revision := OLD.status_revision + 1;
  RETURN NEW;
END $$;
DROP TRIGGER advance_membership_status_revision ON memberships;
CREATE TRIGGER advance_membership_status_revision BEFORE UPDATE OF active,revoked_at ON memberships
FOR EACH ROW WHEN ((OLD.active,OLD.revoked_at) IS DISTINCT FROM (NEW.active,NEW.revoked_at))
EXECUTE FUNCTION advance_membership_status_revision();

CREATE FUNCTION transition_workspace_membership(
  target uuid, member uuid, next_status text, expected_revision integer, session_digest text
) RETURNS TABLE(outcome text, revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); current_membership record; next_revision integer;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RETURN QUERY SELECT 'denied'::text,NULL::integer;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  IF public.permitted_workspace(target) IS NOT TRUE OR NOT EXISTS (
    SELECT FROM public.sessions s JOIN public.identities i ON i.id=s.user_id
    WHERE s.digest=session_digest AND s.user_id=actor AND i.enabled
      AND s.expires_at>now() AND s.last_active_at>now()-interval '30 minutes'
      AND s.authenticated_at BETWEEN now()-interval '10 minutes' AND now()
  ) THEN
    RETURN QUERY SELECT 'denied'::text,NULL::integer;
    RETURN;
  END IF;
  IF next_status IS NULL OR next_status NOT IN ('active','suspended','revoked')
      OR expected_revision IS NULL OR expected_revision<1 THEN
    RETURN QUERY SELECT 'invalid'::text,NULL::integer;
    RETURN;
  END IF;
  IF public.can_change_membership_status(target,member) IS NOT TRUE THEN
    RETURN QUERY SELECT 'denied'::text,NULL::integer;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT FROM public.sessions s WHERE s.digest=session_digest AND s.membership_mfa) THEN
    RETURN QUERY SELECT 'mfa_required'::text,NULL::integer;
    RETURN;
  END IF;
  SELECT public.membership_status(m.active,m.revoked_at IS NOT NULL) AS status,m.status_revision
    INTO current_membership FROM public.memberships m
    WHERE m.workspace_id=target AND m.user_id=member FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'denied'::text,NULL::integer;
  ELSIF current_membership.status=next_status AND
        current_membership.status_revision::bigint-expected_revision BETWEEN 0 AND 1 THEN
    RETURN QUERY SELECT 'saved'::text,current_membership.status_revision;
  ELSIF current_membership.status='revoked' OR current_membership.status_revision<>expected_revision THEN
    RETURN QUERY SELECT 'conflict'::text,NULL::integer;
  ELSE
    UPDATE public.memberships m SET active=(next_status='active'),
      revoked_at=CASE WHEN next_status='revoked' THEN now() END
    WHERE m.workspace_id=target AND m.user_id=member RETURNING m.status_revision INTO next_revision;
    INSERT INTO public.workspace_membership_status_events(workspace_id,member_id,revision,actor_id,active,revoked)
    VALUES(target,member,next_revision,actor,next_status='active',next_status='revoked');
    RETURN QUERY SELECT 'saved'::text,next_revision;
  END IF;
END $$;
REVOKE ALL ON FUNCTION transition_workspace_membership(uuid,uuid,text,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transition_workspace_membership(uuid,uuid,text,integer,text) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION change_membership_status(
  target uuid, member uuid, next_active boolean, expected_revision integer, session_digest text
) RETURNS TABLE(outcome text, revision integer)
LANGUAGE sql SET search_path=pg_catalog,public AS $$
  SELECT * FROM public.transition_workspace_membership(target,member,
    CASE next_active WHEN true THEN 'active' WHEN false THEN 'suspended' END,expected_revision,session_digest)
$$;

CREATE OR REPLACE VIEW workspace_member_directory WITH (security_invoker=true,security_barrier=true) AS
SELECT m.workspace_id,m.user_id AS id,i.name,m.active,m.status_revision,
  membership_status(m.active,m.revoked_at IS NOT NULL) AS status
FROM memberships m JOIN identities i ON i.id=m.user_id
WHERE can_read_workspace_members(m.workspace_id);

CREATE FUNCTION read_workspace_membership_audit_log(
  target uuid, session_digest text, status_filter text, cursor_member uuid, cursor_revision integer
) RETURNS TABLE(member_id uuid, member_name text, actor_id uuid, actor_name text,
  status text, revision integer, occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE cursor_time timestamptz;
BEGIN
  IF public.can_read_workspace_membership_audit(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Membership audit access denied';
  END IF;
  IF NOT EXISTS (
    SELECT FROM public.sessions s JOIN public.identities i ON i.id=s.user_id
    WHERE s.digest=session_digest AND s.user_id=public.app_user_id() AND i.enabled
      AND s.expires_at>now() AND s.last_active_at>now()-interval '30 minutes'
      AND s.membership_mfa AND s.authenticated_at BETWEEN now()-interval '10 minutes' AND now()
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
  IF cursor_member IS NOT NULL THEN
    SELECT e.occurred_at INTO cursor_time FROM public.workspace_membership_status_events e
      WHERE e.workspace_id=target AND e.member_id=cursor_member AND e.revision=cursor_revision
        AND (status_filter IS NULL OR status_filter=public.membership_status(e.active,e.revoked)
          OR (status_filter='legacy' AND NOT e.revoked));
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid audit cursor';
    END IF;
  END IF;
  RETURN QUERY SELECT e.member_id,m.name,e.actor_id,a.name,
      public.membership_status(e.active,e.revoked),e.revision,e.occurred_at
    FROM public.workspace_membership_status_events e
    LEFT JOIN public.identities m ON m.id=e.member_id
    LEFT JOIN public.identities a ON a.id=e.actor_id
    WHERE e.workspace_id=target AND (status_filter IS NULL OR status_filter=public.membership_status(e.active,e.revoked)
      OR (status_filter='legacy' AND NOT e.revoked))
      AND (cursor_time IS NULL OR (e.occurred_at,e.member_id,e.revision)<(cursor_time,cursor_member,cursor_revision))
    ORDER BY e.occurred_at DESC,e.member_id DESC,e.revision DESC LIMIT 51;
END $$;
REVOKE ALL ON FUNCTION read_workspace_membership_audit_log(uuid,text,text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_workspace_membership_audit_log(uuid,text,text,uuid,integer) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION read_workspace_membership_audit(
  target uuid, session_digest text, active_filter boolean, cursor_member uuid, cursor_revision integer
) RETURNS TABLE(member_id uuid, member_name text, actor_id uuid, actor_name text,
  status text, revision integer, occurred_at timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT * FROM public.read_workspace_membership_audit_log(target,session_digest,
    CASE active_filter WHEN true THEN 'active' WHEN false THEN 'suspended' ELSE 'legacy' END,
    cursor_member,cursor_revision)
$$;
