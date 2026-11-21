ALTER TABLE memberships ADD COLUMN status_revision integer NOT NULL DEFAULT 1;
ALTER TABLE sessions ADD COLUMN membership_mfa boolean NOT NULL DEFAULT false;

CREATE FUNCTION advance_membership_status_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.status_revision := OLD.status_revision + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER advance_membership_status_revision BEFORE UPDATE OF active ON memberships
FOR EACH ROW WHEN (OLD.active IS DISTINCT FROM NEW.active)
EXECUTE FUNCTION advance_membership_status_revision();

CREATE TABLE workspace_membership_lifecycle_grants (
  workspace_id uuid NOT NULL,
  operator_id uuid NOT NULL,
  member_id uuid NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY (workspace_id,operator_id,member_id),
  CHECK (operator_id<>member_id),
  FOREIGN KEY (workspace_id,operator_id) REFERENCES memberships ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,member_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE workspace_membership_lifecycle_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_membership_lifecycle_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_membership_lifecycle_grant ON workspace_membership_lifecycle_grants
  TO CURRENT_USER USING (true);
CREATE POLICY read_team_authority_for_lifecycle ON workspace_team_managers
  FOR SELECT TO CURRENT_USER USING (permitted_workspace(workspace_id));

CREATE FUNCTION can_change_membership_status(target uuid, member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target)
    AND public.can_read_workspace_members(target)
    AND EXISTS (SELECT FROM public.workspace_membership_lifecycle_grants g
      WHERE g.workspace_id=target AND g.operator_id=public.app_user_id() AND g.member_id=member
        AND (g.expires_at IS NULL OR g.expires_at>now()))
    AND NOT EXISTS (SELECT FROM public.workspace_membership_lifecycle_grants g
      WHERE g.workspace_id=target AND g.operator_id=member)
    AND NOT EXISTS (SELECT FROM public.workspace_member_directory_readers r
      WHERE r.workspace_id=target AND r.user_id=member)
    AND NOT EXISTS (SELECT FROM public.workspace_team_managers t
      WHERE t.workspace_id=target AND t.user_id=member)
    AND NOT EXISTS (SELECT FROM public.workspace_storage_managers s
      WHERE s.workspace_id=target AND s.user_id=member)
$$;
REVOKE ALL ON FUNCTION can_change_membership_status(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_change_membership_status(uuid,uuid) TO dashboard_runtime;

CREATE TABLE workspace_membership_status_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  member_id uuid NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL,
  active boolean NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,member_id,revision)
);
ALTER TABLE workspace_membership_status_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_membership_status_events FORCE ROW LEVEL SECURITY;
CREATE POLICY record_membership_status_event ON workspace_membership_status_events
  FOR INSERT TO CURRENT_USER WITH CHECK (true);
CREATE POLICY inspect_membership_status_event ON workspace_membership_status_events
  FOR SELECT TO CURRENT_USER USING (true);

CREATE FUNCTION change_membership_status(
  target uuid, member uuid, next_active boolean, expected_revision integer, session_digest text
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
  IF next_active IS NULL OR expected_revision IS NULL OR expected_revision<1 THEN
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
  SELECT m.active,m.status_revision INTO current_membership FROM public.memberships m
    WHERE m.workspace_id=target AND m.user_id=member FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'denied'::text,NULL::integer;
  ELSIF current_membership.active=next_active AND
        current_membership.status_revision::bigint-expected_revision BETWEEN 0 AND 1 THEN
    RETURN QUERY SELECT 'saved'::text,current_membership.status_revision;
  ELSIF current_membership.status_revision<>expected_revision THEN
    RETURN QUERY SELECT 'conflict'::text,NULL::integer;
  ELSE
    UPDATE public.memberships m SET active=next_active
    WHERE m.workspace_id=target AND m.user_id=member RETURNING m.status_revision INTO next_revision;
    INSERT INTO public.workspace_membership_status_events(workspace_id,member_id,revision,actor_id,active)
    VALUES(target,member,next_revision,actor,next_active);
    RETURN QUERY SELECT 'saved'::text,next_revision;
  END IF;
END $$;
REVOKE ALL ON FUNCTION change_membership_status(uuid,uuid,boolean,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION change_membership_status(uuid,uuid,boolean,integer,text) TO dashboard_runtime;

CREATE OR REPLACE VIEW workspace_member_directory WITH (security_invoker=true,security_barrier=true) AS
SELECT m.workspace_id,m.user_id AS id,i.name,m.active,m.status_revision
FROM memberships m JOIN identities i ON i.id=m.user_id
WHERE can_read_workspace_members(m.workspace_id);
