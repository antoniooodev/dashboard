CREATE TABLE auth_flow_rate_limits (
  flow text NOT NULL CHECK (flow IN ('login', 'invitation', 'recovery')),
  source_digest text NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  attempts smallint NOT NULL CHECK (attempts BETWEEN 1 AND 30),
  PRIMARY KEY (flow, source_digest)
);
ALTER TABLE auth_flow_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_flow_rate_limits FORCE ROW LEVEL SECURITY;
CREATE POLICY maintain_auth_flow_rate_limits ON auth_flow_rate_limits
  TO CURRENT_USER USING (true);
CREATE INDEX auth_flow_rate_limits_expiry ON auth_flow_rate_limits(expires_at);

CREATE FUNCTION consume_auth_flow_limit(request_flow text, request_source text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  checked_at timestamptz := clock_timestamp();
  request_limit integer;
  retry_after integer := 0;
BEGIN
  request_limit := CASE request_flow WHEN 'login' THEN 30
    WHEN 'invitation' THEN 12 WHEN 'recovery' THEN 10 END;
  IF request_limit IS NULL OR request_source IS NULL
    OR request_source !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid authentication limit key' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.auth_flow_rate_limits AS quota(flow,source_digest,expires_at,attempts)
  VALUES (request_flow, request_source, checked_at+interval '1 minute', 1)
  ON CONFLICT (flow, source_digest) DO UPDATE
  SET expires_at = CASE WHEN quota.expires_at<=checked_at THEN excluded.expires_at ELSE quota.expires_at END,
      attempts = CASE WHEN quota.expires_at<=checked_at THEN 1 ELSE quota.attempts+1 END
  WHERE quota.expires_at<=checked_at OR quota.attempts<request_limit;

  IF NOT FOUND THEN
    SELECT least(60, greatest(1, ceil(extract(epoch FROM quota.expires_at-checked_at))::integer))
      INTO retry_after FROM public.auth_flow_rate_limits quota
      WHERE quota.flow=request_flow AND quota.source_digest=request_source;
  END IF;

  WITH expired AS (
    SELECT flow,source_digest FROM public.auth_flow_rate_limits
    WHERE expires_at<=checked_at ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.auth_flow_rate_limits quota USING expired
    WHERE quota.flow=expired.flow AND quota.source_digest=expired.source_digest;

  RETURN retry_after;
END $$;
REVOKE ALL ON FUNCTION consume_auth_flow_limit(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consume_auth_flow_limit(text,text) TO dashboard_runtime;
