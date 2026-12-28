-- What the page of an invitation says before the sign-in. Only the holder of a
-- link that still works reads it, and the address stays partly hidden because
-- links get forwarded.
CREATE FUNCTION read_workspace_invitation_card(secret_digest text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object(
      'workspace', w.name,
      'inviter', p.name,
      'email', left(i.recipient_email,1) || '•••' || substr(i.recipient_email, strpos(i.recipient_email,'@')),
      'expiresAt', i.expires_at)
    FROM public.workspace_invitations i
    JOIN public.workspaces w ON w.id=i.workspace_id
    JOIN public.identities p ON p.id=i.issuer_id
    WHERE i.token_digest=secret_digest AND public.can_start_workspace_invitation(secret_digest)
$$;
REVOKE ALL ON FUNCTION read_workspace_invitation_card(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_workspace_invitation_card(text) TO dashboard_runtime;
