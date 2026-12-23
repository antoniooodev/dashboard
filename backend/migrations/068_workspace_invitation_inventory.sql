CREATE FUNCTION read_workspace_invitations(
  target uuid, session_digest text, status_filter text, before_invitation uuid
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE before_issued_at timestamptz;
BEGIN
  PERFORM public.require_invitation_operator(target,session_digest);
  IF status_filter IS NOT NULL AND status_filter NOT IN ('pending','accepted','cancelled','expired') THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid invitation status';
  END IF;
  IF before_invitation IS NOT NULL THEN
    SELECT i.issued_at INTO before_issued_at FROM public.workspace_invitations i
      WHERE i.workspace_id=target AND i.id=before_invitation;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid invitation cursor';
    END IF;
  END IF;

  RETURN (WITH entries AS (
    SELECT i.id,i.recipient_email AS email,i.issued_at AS "issuedAt",i.expires_at AS "expiresAt",
      CASE WHEN i.accepted_at IS NOT NULL THEN 'accepted' WHEN i.cancelled_at IS NOT NULL THEN 'cancelled'
        WHEN i.expires_at<=now() OR NOT public.invitation_issuer_active(target,i.issuer_id) THEN 'expired'
        ELSE 'pending' END AS status,
      i.mail_status AS delivery
    FROM public.workspace_invitations i
    WHERE i.workspace_id=target
      AND (before_invitation IS NULL OR (i.issued_at,i.id)<(before_issued_at,before_invitation))
  ), candidates AS MATERIALIZED (
    SELECT * FROM entries WHERE status_filter IS NULL OR status=status_filter
    ORDER BY "issuedAt" DESC,id DESC LIMIT 51
  ), page AS (
    SELECT * FROM candidates ORDER BY "issuedAt" DESC,id DESC LIMIT 50
  )
  SELECT jsonb_build_object(
    'pending',public.workspace_pending_invitation_count(target,session_digest),
    'invitations',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(to_jsonb(p) ||
      jsonb_build_object('delivery',CASE WHEN delivery='queued' AND status<>'pending' THEN 'discarded' ELSE delivery END))
      ORDER BY p."issuedAt" DESC,p.id DESC) FROM page p),'[]'::jsonb),
    'next',CASE WHEN (SELECT count(*) FROM candidates)>50
      THEN (SELECT id FROM page ORDER BY "issuedAt",id LIMIT 1) END));
END $$;

REVOKE ALL ON FUNCTION read_workspace_invitations(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_workspace_invitations(uuid,text,text,uuid) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION list_workspace_invitations(target uuid, session_digest text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.read_workspace_invitations(target,session_digest,NULL,NULL)-'next'
$$;
