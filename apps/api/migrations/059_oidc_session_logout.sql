ALTER TABLE sessions ADD COLUMN provider_sid_digest text CHECK (provider_sid_digest ~ '^[a-f0-9]{64}$');
CREATE INDEX sessions_provider_sid ON sessions(user_id,provider_sid_digest)
  WHERE provider_sid_digest IS NOT NULL;

CREATE TABLE oidc_ended_sessions (
  issuer text NOT NULL,
  subject text NOT NULL,
  sid_digest text NOT NULL CHECK (sid_digest ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL DEFAULT (now()+interval '24 hours'),
  PRIMARY KEY (issuer,subject,sid_digest)
);
ALTER TABLE oidc_ended_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE oidc_ended_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY maintain_oidc_ended_sessions ON oidc_ended_sessions TO CURRENT_USER USING (true);
CREATE INDEX oidc_ended_sessions_expiry ON oidc_ended_sessions(issuer,expires_at);

CREATE FUNCTION lock_provider_session(provider text, principal text, provider_sid text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,public AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array(provider,principal,provider_sid)::text,5208))
$$;

CREATE FUNCTION provider_session_can_start(provider text, principal text, provider_sid text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.lock_provider_session(provider,principal,provider_sid);
  RETURN NOT EXISTS (SELECT FROM public.oidc_ended_sessions e
    WHERE e.issuer=provider AND e.subject=principal AND e.sid_digest=provider_sid AND e.expires_at>now());
END $$;

CREATE FUNCTION end_provider_session(provider text, principal text, provider_sid text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.lock_provider_session(provider,principal,provider_sid);
  DELETE FROM public.oidc_ended_sessions WHERE issuer=provider AND expires_at<=now();
  INSERT INTO public.oidc_ended_sessions(issuer,subject,sid_digest) VALUES(provider,principal,provider_sid)
    ON CONFLICT DO NOTHING;
  WITH ended AS (
    DELETE FROM public.sessions s USING public.identities i
    WHERE i.issuer=provider AND i.subject=principal AND i.id=s.user_id
      AND s.provider_sid_digest=provider_sid
    RETURNING s.user_id,s.expires_at,s.last_active_at
  )
  INSERT INTO public.account_events(user_id,kind)
    SELECT DISTINCT user_id,'session_revoked' FROM ended
    WHERE expires_at>now() AND last_active_at>now()-interval '30 minutes';
END $$;

REVOKE ALL ON FUNCTION lock_provider_session(text,text,text),
  provider_session_can_start(text,text,text),end_provider_session(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provider_session_can_start(text,text,text),end_provider_session(text,text,text)
  TO dashboard_runtime;
