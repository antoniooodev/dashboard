ALTER TABLE login_flows ADD COLUMN invitation_digest text
  CHECK (invitation_digest IS NULL OR (invitation_digest ~ '^[0-9a-f]{64}$' AND initiator_digest IS NULL));

CREATE TABLE workspace_invitation_managers (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE workspace_invitation_managers ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_invitation_managers FORCE ROW LEVEL SECURITY;
CREATE POLICY own_invitation_grant ON workspace_invitation_managers FOR SELECT
  USING (permitted_workspace(workspace_id) AND user_id=app_user_id());
CREATE POLICY provision_invitation_grant ON workspace_invitation_managers TO CURRENT_USER USING (true);
GRANT SELECT ON workspace_invitation_managers TO dashboard_runtime;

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
    AND NOT EXISTS (SELECT FROM public.workspace_invitation_managers i
      WHERE i.workspace_id=target AND i.user_id=member)
$$;

CREATE TABLE workspace_invitations (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  issuer_id uuid NOT NULL,
  recipient_email text NOT NULL CHECK (length(recipient_email) BETWEEN 3 AND 254),
  token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now()+interval '24 hours'),
  cancelled_at timestamptz,
  accepted_at timestamptz,
  accepted_by uuid,
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,issuer_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,accepted_by) REFERENCES memberships,
  CHECK (accepted_at IS NULL OR cancelled_at IS NULL),
  CHECK ((accepted_at IS NULL)=(accepted_by IS NULL))
);
ALTER TABLE workspace_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_invitations ON workspace_invitations TO CURRENT_USER USING (true);
CREATE INDEX workspace_invitation_history ON workspace_invitations(workspace_id,issued_at DESC,id DESC);

CREATE FUNCTION invitation_issuer_active(target uuid, issuer uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT FROM public.workspace_invitation_managers g
    JOIN public.memberships m USING (workspace_id,user_id)
    JOIN public.workspaces w ON w.id=m.workspace_id
    JOIN public.identities i ON i.id=m.user_id
    WHERE g.workspace_id=$1 AND g.user_id=$2 AND w.active AND m.active AND i.enabled
      AND (g.expires_at IS NULL OR g.expires_at>now()))
$$;
REVOKE ALL ON FUNCTION invitation_issuer_active(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION can_manage_workspace_invitations(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND public.invitation_issuer_active(target,public.app_user_id())
$$;
REVOKE ALL ON FUNCTION can_manage_workspace_invitations(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_manage_workspace_invitations(uuid) TO dashboard_runtime;

CREATE FUNCTION require_invitation_operator(target uuid, session_digest text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.can_manage_workspace_invitations(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace invitation access denied';
  END IF;
  IF NOT EXISTS (SELECT FROM public.sessions s
    WHERE s.digest=session_digest AND s.user_id=public.app_user_id() AND s.membership_mfa
      AND s.authenticated_at BETWEEN now()-interval '10 minutes' AND now()
      AND s.expires_at>now() AND s.last_active_at>now()-interval '30 minutes') THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
END $$;
REVOKE ALL ON FUNCTION require_invitation_operator(uuid,text) FROM PUBLIC;

CREATE FUNCTION list_workspace_invitations(target uuid, session_digest text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_invitation_operator(target,session_digest);
  RETURN (WITH entries AS MATERIALIZED (
    SELECT id,recipient_email AS email,issued_at AS "issuedAt",expires_at AS "expiresAt",
      CASE WHEN accepted_at IS NOT NULL THEN 'accepted' WHEN cancelled_at IS NOT NULL THEN 'cancelled'
        WHEN expires_at<=now() OR NOT public.invitation_issuer_active(target,issuer_id) THEN 'expired'
        ELSE 'pending' END AS status
    FROM public.workspace_invitations WHERE workspace_id=target
  ), page AS (SELECT * FROM entries ORDER BY "issuedAt" DESC,id DESC LIMIT 50)
  SELECT jsonb_build_object('pending',(SELECT count(*) FROM entries WHERE status='pending'),
    'invitations',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p."issuedAt" DESC,p.id DESC) FROM page p),'[]'::jsonb)));
END $$;

CREATE FUNCTION issue_workspace_invitation(target uuid, session_digest text, recipient text, secret_digest text)
RETURNS TABLE(id uuid, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_invitation_operator(target,session_digest);
  IF EXISTS (SELECT FROM public.workspace_invitations i WHERE i.workspace_id=target
    AND i.recipient_email=recipient AND i.cancelled_at IS NULL AND i.accepted_at IS NULL
    AND i.expires_at>now() AND public.invitation_issuer_active(target,i.issuer_id)) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Pending workspace invitation exists';
  END IF;
  RETURN QUERY INSERT INTO public.workspace_invitations AS i(workspace_id,issuer_id,recipient_email,token_digest)
    VALUES(target,public.app_user_id(),recipient,secret_digest) RETURNING i.id,i.expires_at;
END $$;

CREATE FUNCTION cancel_workspace_invitation(target uuid, session_digest text, invitation uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_invitation_operator(target,session_digest);
  UPDATE public.workspace_invitations SET cancelled_at=coalesce(cancelled_at,now())
    WHERE workspace_id=target AND id=invitation AND accepted_at IS NULL;
  RETURN FOUND;
END $$;

CREATE FUNCTION can_start_workspace_invitation(secret_digest text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT FROM public.workspace_invitations i WHERE i.token_digest=secret_digest
    AND i.expires_at>now() AND i.accepted_at IS NULL AND i.cancelled_at IS NULL
    AND public.invitation_issuer_active(i.workspace_id,i.issuer_id))
$$;

CREATE FUNCTION accept_workspace_invitation(secret_digest text, provider text, principal text, recipient text, display_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE target uuid; invite record; account uuid; joined uuid;
BEGIN
  SELECT i.workspace_id INTO target FROM public.workspace_invitations i WHERE i.token_digest=secret_digest;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  SELECT i.id,i.issuer_id INTO invite FROM public.workspace_invitations i WHERE i.token_digest=secret_digest
    AND i.workspace_id=target AND i.recipient_email=recipient AND i.expires_at>clock_timestamp()
    AND i.accepted_at IS NULL AND i.cancelled_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT public.invitation_issuer_active(target,invite.issuer_id) THEN RETURN NULL; END IF;
  INSERT INTO public.identities(issuer,subject,name) VALUES(provider,principal,display_name)
    ON CONFLICT (issuer,subject) DO NOTHING;
  SELECT i.id INTO account FROM public.identities i WHERE i.issuer=provider AND i.subject=principal AND i.enabled FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.memberships(workspace_id,user_id) VALUES(target,account)
    ON CONFLICT (workspace_id,user_id) DO NOTHING RETURNING user_id INTO joined;
  IF joined IS NULL THEN RETURN NULL; END IF;
  UPDATE public.workspace_invitations SET accepted_at=now(),accepted_by=account WHERE workspace_id=target AND id=invite.id;
  RETURN account;
END $$;
REVOKE ALL ON FUNCTION list_workspace_invitations(uuid,text), issue_workspace_invitation(uuid,text,text,text),
  cancel_workspace_invitation(uuid,text,uuid), can_start_workspace_invitation(text),
  accept_workspace_invitation(text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_workspace_invitations(uuid,text), issue_workspace_invitation(uuid,text,text,text),
  cancel_workspace_invitation(uuid,text,uuid), can_start_workspace_invitation(text),
  accept_workspace_invitation(text,text,text,text,text) TO dashboard_runtime;
