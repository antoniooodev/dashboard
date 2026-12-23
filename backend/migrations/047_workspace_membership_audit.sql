CREATE TABLE workspace_membership_audit_readers (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE workspace_membership_audit_readers ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_membership_audit_readers FORCE ROW LEVEL SECURITY;
CREATE POLICY own_membership_audit_grant ON workspace_membership_audit_readers
  FOR SELECT USING (permitted_workspace(workspace_id) AND user_id=app_user_id());
CREATE POLICY provision_membership_audit_grant ON workspace_membership_audit_readers
  TO CURRENT_USER USING (true);
GRANT SELECT ON workspace_membership_audit_readers TO dashboard_runtime;

CREATE FUNCTION can_read_workspace_membership_audit(target uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM workspace_membership_audit_readers r
    WHERE r.workspace_id=target AND r.user_id=app_user_id()
      AND (r.expires_at IS NULL OR r.expires_at>now()))
    AND permitted_workspace(target)
$$;
REVOKE ALL ON FUNCTION can_read_workspace_membership_audit(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_read_workspace_membership_audit(uuid) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION can_change_membership_status(target uuid, member uuid) RETURNS boolean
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
    AND NOT EXISTS (SELECT FROM public.workspace_membership_audit_readers a
      WHERE a.workspace_id=target AND a.user_id=member)
$$;

CREATE INDEX membership_status_events_recent
  ON workspace_membership_status_events(workspace_id,occurred_at DESC,member_id DESC,revision DESC);

CREATE FUNCTION read_workspace_membership_audit(
  target uuid, session_digest text, active_filter boolean, cursor_member uuid, cursor_revision integer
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
        AND (active_filter IS NULL OR e.active=active_filter);
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid audit cursor';
    END IF;
  END IF;
  RETURN QUERY SELECT e.member_id,m.name,e.actor_id,a.name,
      CASE WHEN e.active THEN 'active' ELSE 'suspended' END,e.revision,e.occurred_at
    FROM public.workspace_membership_status_events e
    LEFT JOIN public.identities m ON m.id=e.member_id
    LEFT JOIN public.identities a ON a.id=e.actor_id
    WHERE e.workspace_id=target AND (active_filter IS NULL OR e.active=active_filter)
      AND (cursor_time IS NULL OR (e.occurred_at,e.member_id,e.revision)<(cursor_time,cursor_member,cursor_revision))
    ORDER BY e.occurred_at DESC,e.member_id DESC,e.revision DESC LIMIT 51;
END $$;
REVOKE ALL ON FUNCTION read_workspace_membership_audit(uuid,text,boolean,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_workspace_membership_audit(uuid,text,boolean,uuid,integer) TO dashboard_runtime;
