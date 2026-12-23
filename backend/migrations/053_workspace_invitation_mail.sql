ALTER TABLE workspace_invitations
  ADD COLUMN mail_nonce uuid,
  ADD COLUMN mail_status text CHECK (mail_status IN ('queued','sent','failed','discarded')),
  ADD COLUMN mail_attempts smallint NOT NULL DEFAULT 0 CHECK (mail_attempts BETWEEN 0 AND 3),
  ADD COLUMN mail_next_attempt_at timestamptz,
  ADD CHECK ((mail_status IS NOT DISTINCT FROM 'queued')=(mail_nonce IS NOT NULL)),
  ADD CHECK ((mail_nonce IS NOT NULL)=(mail_next_attempt_at IS NOT NULL));

CREATE INDEX workspace_invitation_mail_due
  ON workspace_invitations(mail_next_attempt_at,workspace_id,id) WHERE mail_status='queued';

CREATE TABLE workspace_invitation_mail_delegations (
  workspace_id uuid REFERENCES workspaces ON DELETE CASCADE,
  login_name name NOT NULL,
  PRIMARY KEY (workspace_id,login_name)
);
ALTER TABLE workspace_invitation_mail_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_invitation_mail_delegations FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_invitation_mail ON workspace_invitation_mail_delegations TO CURRENT_USER USING (true);

CREATE FUNCTION enqueue_workspace_invitation_mail(target uuid, session_digest text, invitation uuid, nonce uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_invitation_operator(target,session_digest);
  UPDATE public.workspace_invitations SET mail_nonce=nonce,mail_status='queued',mail_next_attempt_at=now()
    WHERE workspace_id=target AND id=invitation AND issuer_id=public.app_user_id()
      AND issued_at=now() AND accepted_at IS NULL AND cancelled_at IS NULL AND mail_status IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Invitation is unavailable for mail enqueue';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION list_workspace_invitations(target uuid, session_digest text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_invitation_operator(target,session_digest);
  RETURN (WITH entries AS MATERIALIZED (
    SELECT id,recipient_email AS email,issued_at AS "issuedAt",expires_at AS "expiresAt",
      CASE WHEN accepted_at IS NOT NULL THEN 'accepted' WHEN cancelled_at IS NOT NULL THEN 'cancelled'
        WHEN expires_at<=now() OR NOT public.invitation_issuer_active(target,issuer_id) THEN 'expired'
        ELSE 'pending' END AS status,
      mail_status AS delivery
    FROM public.workspace_invitations WHERE workspace_id=target
  ), page AS (SELECT * FROM entries ORDER BY "issuedAt" DESC,id DESC LIMIT 50)
  SELECT jsonb_build_object('pending',(SELECT count(*) FROM entries WHERE status='pending'),
    'invitations',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(to_jsonb(p) ||
      jsonb_build_object('delivery',CASE WHEN delivery='queued' AND status<>'pending' THEN 'discarded' ELSE delivery END))
      ORDER BY p."issuedAt" DESC,p.id DESC) FROM page p),'[]'::jsonb)));
END $$;

CREATE FUNCTION pending_workspace_invitation_mail(batch_size integer)
RETURNS TABLE(workspace_id uuid,id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT i.workspace_id,i.id FROM public.workspace_invitations i
  JOIN public.workspace_invitation_mail_delegations d USING (workspace_id)
  WHERE d.login_name=session_user AND i.mail_status='queued' AND i.mail_next_attempt_at<=now()
  ORDER BY i.mail_next_attempt_at,i.workspace_id,i.id LIMIT greatest(0,least(coalesce(batch_size,0),25))
$$;

CREATE FUNCTION lock_workspace_invitation_mail(target uuid, invitation uuid)
RETURNS TABLE(email text,nonce uuid,secret_digest text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE job public.workspace_invitations%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.workspace_invitation_mail_delegations
    WHERE workspace_id=target AND login_name=session_user FOR SHARE;
  IF NOT FOUND OR NOT pg_try_advisory_xact_lock_shared(hashtextextended(target::text,5321)) THEN RETURN; END IF;
  SELECT * INTO job FROM public.workspace_invitations
    WHERE workspace_id=target AND id=invitation AND mail_status='queued'
      AND mail_next_attempt_at<=clock_timestamp() FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  IF job.cancelled_at IS NULL AND job.accepted_at IS NULL AND job.expires_at>clock_timestamp() THEN
    PERFORM 1 FROM public.workspace_invitation_managers g
      JOIN public.memberships m USING (workspace_id,user_id)
      JOIN public.workspaces w ON w.id=m.workspace_id
      JOIN public.identities i ON i.id=m.user_id
      WHERE g.workspace_id=target AND g.user_id=job.issuer_id AND w.active AND m.active AND i.enabled
        AND (g.expires_at IS NULL OR g.expires_at>clock_timestamp())
      FOR SHARE OF g,m,w,i NOWAIT;
    IF FOUND THEN
      RETURN QUERY SELECT job.recipient_email,job.mail_nonce,job.token_digest;
      RETURN;
    END IF;
  END IF;
  UPDATE public.workspace_invitations SET mail_status='discarded',mail_nonce=NULL,mail_next_attempt_at=NULL
    WHERE workspace_id=target AND id=invitation;
EXCEPTION WHEN lock_not_available THEN RETURN;
END $$;

CREATE FUNCTION settle_workspace_invitation_mail(target uuid, invitation uuid, outcome text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE state text;
BEGIN
  IF outcome IS NULL OR outcome NOT IN ('sent','retry','failed') THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid mail outcome';
  END IF;
  PERFORM 1 FROM public.workspace_invitation_mail_delegations
    WHERE workspace_id=target AND login_name=session_user FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.workspace_invitations SET mail_attempts=mail_attempts+1,
    mail_status=CASE WHEN outcome='retry' THEN CASE WHEN mail_attempts<2
      THEN 'queued' ELSE 'failed' END ELSE outcome END,
    mail_next_attempt_at=CASE WHEN outcome='retry' AND mail_attempts<2
      THEN clock_timestamp()+interval '30 seconds'*(mail_attempts+1) END,
    mail_nonce=CASE WHEN outcome='retry' AND mail_attempts<2 THEN mail_nonce END
    WHERE workspace_id=target AND id=invitation AND mail_status='queued'
      AND mail_next_attempt_at<=clock_timestamp()
    RETURNING mail_status INTO state;
  RETURN state;
END $$;

REVOKE ALL ON FUNCTION enqueue_workspace_invitation_mail(uuid,text,uuid,uuid),
  pending_workspace_invitation_mail(integer), lock_workspace_invitation_mail(uuid,uuid),
  settle_workspace_invitation_mail(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION enqueue_workspace_invitation_mail(uuid,text,uuid,uuid) TO dashboard_runtime;
