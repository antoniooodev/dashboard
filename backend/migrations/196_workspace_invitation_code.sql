-- A short code opens the same invitation as its link, for people who receive it
-- by voice. It ends with the invitation and never replaces the verified address.
ALTER TABLE workspace_invitations ADD COLUMN code_digest text
  CHECK (code_digest ~ '^[0-9a-f]{64}$');
CREATE UNIQUE INDEX workspace_invitation_codes ON workspace_invitations(code_digest)
  WHERE accepted_at IS NULL AND cancelled_at IS NULL;

CREATE FUNCTION issue_workspace_invitation(
  target uuid, session_digest text, recipient text, secret_digest text, short_digest text
) RETURNS TABLE(id uuid, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  SELECT i.id,i.expires_at INTO id,expires_at
    FROM public.issue_workspace_invitation(target,session_digest,recipient,secret_digest) i;
  UPDATE public.workspace_invitations i SET code_digest=short_digest
    WHERE i.workspace_id=target AND i.id=issue_workspace_invitation.id;
  RETURN NEXT;
END $$;

-- The digest of the link that a code stands for, while the invitation works.
CREATE FUNCTION workspace_invitation_of_code(short_digest text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT i.token_digest FROM public.workspace_invitations i
    WHERE i.code_digest=short_digest AND i.accepted_at IS NULL AND i.cancelled_at IS NULL
      AND public.can_start_workspace_invitation(i.token_digest)
$$;
REVOKE ALL ON FUNCTION issue_workspace_invitation(uuid,text,text,text,text),
  workspace_invitation_of_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION issue_workspace_invitation(uuid,text,text,text,text),
  workspace_invitation_of_code(text) TO dashboard_runtime;
