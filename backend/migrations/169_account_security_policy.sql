ALTER TABLE account_events DROP CONSTRAINT account_events_kind_check;
ALTER TABLE account_events ADD CHECK(kind IN ('signed_in','signed_out','session_revoked','new_browser','sign_in_burst'));

CREATE TABLE account_security_policies (
  user_id uuid PRIMARY KEY REFERENCES identities,
  anomaly_notices boolean NOT NULL,
  session_hours smallint NOT NULL CHECK(session_hours IN (2,4,8)),
  revision integer NOT NULL CHECK(revision>0)
);
CREATE TABLE account_known_browsers (
  user_id uuid NOT NULL REFERENCES identities,
  family text NOT NULL CHECK(family IN ('Chrome','Edge','Firefox','Safari')),
  PRIMARY KEY(user_id,family)
);
ALTER TABLE account_security_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_security_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY own_account_security_policy ON account_security_policies USING(user_id=app_user_id());
ALTER TABLE account_known_browsers ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_known_browsers FORCE ROW LEVEL SECURITY;
CREATE POLICY own_account_browsers ON account_known_browsers USING(user_id=app_user_id());
GRANT SELECT,INSERT,UPDATE ON account_security_policies TO dashboard_runtime;
GRANT SELECT,INSERT ON account_known_browsers TO dashboard_runtime;

CREATE FUNCTION sign_in_with_security_policy(browser text) RETURNS smallint
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
DECLARE current_policy public.account_security_policies%ROWTYPE;
DECLARE had_known_browser boolean;
DECLARE new_browser boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,5323));
  SELECT p.* INTO current_policy FROM public.account_security_policies p WHERE p.user_id=actor;
  INSERT INTO public.account_events(user_id,kind) VALUES(actor,'signed_in');
  IF current_policy.anomaly_notices THEN
    IF browser IN ('Chrome','Edge','Firefox','Safari') THEN
      SELECT EXISTS(SELECT FROM public.account_known_browsers b WHERE b.user_id=actor) INTO had_known_browser;
      INSERT INTO public.account_known_browsers(user_id,family) VALUES(actor,browser) ON CONFLICT DO NOTHING;
      new_browser := FOUND AND had_known_browser;
      IF new_browser THEN INSERT INTO public.account_events(user_id,kind) VALUES(actor,'new_browser'); END IF;
    END IF;
    IF NOT EXISTS(SELECT FROM public.account_events e WHERE e.user_id=actor AND e.kind='sign_in_burst'
       AND e.occurred_at>now()-interval '1 hour')
       AND EXISTS(SELECT FROM public.account_events e WHERE e.user_id=actor AND e.kind='signed_in'
         AND e.occurred_at>now()-interval '10 minutes' OFFSET 4 LIMIT 1) THEN
      INSERT INTO public.account_events(user_id,kind) VALUES(actor,'sign_in_burst');
    END IF;
  END IF;
  RETURN coalesce(current_policy.session_hours,8);
END $$;

CREATE FUNCTION save_account_security_policy(session_digest text,expected integer,alert_enabled boolean,hours smallint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
DECLARE current_revision integer;
BEGIN
  IF NOT EXISTS(SELECT FROM public.sessions s
    WHERE (s.user_id,s.digest)=(actor,session_digest)
      AND s.expires_at>clock_timestamp() AND s.last_active_at>clock_timestamp()-interval '30 minutes'
      AND s.authenticated_at BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='PT428';
  END IF;
  IF hours IS NULL OR hours NOT IN (2,4,8) OR alert_enabled IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT400'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,5323));
  SELECT p.revision INTO current_revision FROM public.account_security_policies p WHERE p.user_id=actor;
  PERFORM public.check_scoped_role_revision(expected,current_revision);
  INSERT INTO public.account_security_policies VALUES(actor,alert_enabled,hours,expected+1)
    ON CONFLICT(user_id) DO UPDATE SET anomaly_notices=excluded.anomaly_notices,session_hours=excluded.session_hours,revision=excluded.revision;
  IF alert_enabled THEN
    INSERT INTO public.account_known_browsers(user_id,family)
      SELECT actor,s.browser_family FROM public.sessions s
      WHERE (s.user_id,s.digest)=(actor,session_digest) AND s.browser_family IN ('Chrome','Edge','Firefox','Safari')
      ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.account_known_browsers b WHERE b.user_id=actor;
  END IF;
  RETURN jsonb_build_object('revision',expected+1,'anomaly_notices',alert_enabled,'session_hours',hours);
END $$;

REVOKE ALL ON FUNCTION sign_in_with_security_policy(text),save_account_security_policy(text,integer,boolean,smallint) FROM PUBLIC;
REVOKE INSERT,UPDATE ON account_security_policies FROM dashboard_runtime;
GRANT EXECUTE ON FUNCTION sign_in_with_security_policy(text),save_account_security_policy(text,integer,boolean,smallint) TO dashboard_runtime;
