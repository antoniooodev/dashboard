ALTER TABLE sessions ADD COLUMN last_active_at timestamptz;
-- Preserve the security boundary for pre-migration sessions with unknown recent activity.
UPDATE sessions SET last_active_at=created_at;
ALTER TABLE sessions ALTER COLUMN last_active_at SET DEFAULT now(),
                     ALTER COLUMN last_active_at SET NOT NULL;
CREATE OR REPLACE FUNCTION active_session_user(token_digest text) RETURNS TABLE(id uuid,name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE account uuid;
BEGIN
  SELECT i.id INTO account FROM identities i JOIN sessions s ON s.user_id=i.id
    WHERE s.digest=token_digest AND i.enabled FOR SHARE OF i;
  IF account IS NULL THEN RETURN; END IF;
  -- Record activity at minute granularity to bound write traffic.
  UPDATE sessions SET last_active_at=now()
    WHERE digest=token_digest AND user_id=account AND expires_at>now()
      AND last_active_at>now()-interval '30 minutes' AND last_active_at<now()-interval '1 minute';
  RETURN QUERY SELECT i.id,i.name FROM identities i JOIN sessions s ON s.user_id=i.id
    WHERE s.digest=token_digest AND i.id=account AND s.expires_at>now()
      AND s.last_active_at>now()-interval '30 minutes' FOR SHARE OF s;
END $$;
