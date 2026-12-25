CREATE FUNCTION has_recent_invitation_mfa(session_digest text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT FROM public.sessions s
    WHERE s.digest=session_digest AND s.user_id=public.app_user_id() AND s.membership_mfa
      AND s.authenticated_at BETWEEN now()-interval '10 minutes' AND now()
      AND s.expires_at>now() AND s.last_active_at>now()-interval '30 minutes'
  )
$$;
REVOKE ALL ON FUNCTION has_recent_invitation_mfa(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION require_invitation_operator(target uuid, session_digest text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.can_manage_workspace_invitations(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace invitation access denied';
  END IF;
  IF NOT public.has_recent_invitation_mfa(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
END $$;

CREATE FUNCTION workspace_pending_invitation_count(target uuid, session_digest text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN public.can_manage_workspace_invitations(target)
    AND public.has_recent_invitation_mfa(session_digest) THEN (
      SELECT count(*)::int FROM public.workspace_invitations i
      WHERE i.workspace_id=target AND i.accepted_at IS NULL AND i.cancelled_at IS NULL
        AND i.expires_at>now() AND public.invitation_issuer_active(i.workspace_id,i.issuer_id)
    ) END
$$;
REVOKE ALL ON FUNCTION workspace_pending_invitation_count(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION workspace_pending_invitation_count(uuid,text) TO dashboard_runtime;
