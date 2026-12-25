CREATE TABLE workspace_timezone_settings (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
  timezone text NOT NULL CHECK (length(timezone) BETWEEN 3 AND 80),
  revision integer NOT NULL CHECK (revision>0)
);
ALTER TABLE workspace_timezone_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_timezone_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_workspace_timezone_settings ON workspace_timezone_settings
  TO CURRENT_USER USING (true);

CREATE TABLE workspace_timezone_delegations (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE workspace_timezone_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_timezone_delegations FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_workspace_timezone_delegations ON workspace_timezone_delegations
  TO CURRENT_USER USING (true);

CREATE TABLE workspace_timezone_changes (
  workspace_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL,
  previous_timezone text NOT NULL,
  timezone text NOT NULL CHECK (timezone<>previous_timezone),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,revision),
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE workspace_timezone_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_timezone_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_reads_workspace_timezone_changes ON workspace_timezone_changes
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_workspace_timezone_changes ON workspace_timezone_changes
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE FUNCTION workspace_default_timezone(target uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN public.permitted_workspace(target) THEN coalesce(
    (SELECT s.timezone FROM public.workspace_timezone_settings s WHERE s.workspace_id=target),'UTC') END
$$;

CREATE FUNCTION can_manage_workspace_timezone(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND EXISTS (
    SELECT FROM public.workspace_timezone_delegations d
    WHERE d.workspace_id=target AND d.user_id=public.app_user_id()
      AND (d.expires_at IS NULL OR d.expires_at>now())
  )
$$;

CREATE FUNCTION require_workspace_timezone_operator(target uuid, session_digest text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace timezone administration denied';
  END IF;
  PERFORM 1 FROM public.workspace_timezone_delegations d
    WHERE d.workspace_id=target AND d.user_id=public.app_user_id()
      AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp()) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace timezone administration denied';
  END IF;
  IF NOT EXISTS (SELECT FROM public.sessions s
    WHERE s.digest=session_digest AND s.user_id=public.app_user_id() AND s.membership_mfa
      AND s.authenticated_at BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()
      AND s.expires_at>clock_timestamp() AND s.last_active_at>clock_timestamp()-interval '30 minutes') THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
END $$;

CREATE FUNCTION read_workspace_timezone(target uuid, session_digest text)
RETURNS TABLE(timezone text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_workspace_timezone_operator(target,session_digest);
  RETURN QUERY SELECT coalesce(s.timezone,'UTC'),coalesce(s.revision,0)
    FROM (VALUES (target)) AS requested(id)
    LEFT JOIN public.workspace_timezone_settings s ON s.workspace_id=requested.id;
END $$;

CREATE FUNCTION change_workspace_timezone(target uuid, session_digest text, next_timezone text, expected_revision integer)
RETURNS TABLE(timezone text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        current_timezone text;
        current_revision integer;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace timezone administration denied';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_workspace_timezone_operator(target,session_digest);
  IF next_timezone IS NULL OR length(next_timezone) NOT BETWEEN 3 AND 80
     OR next_timezone !~ '^(UTC|[A-Za-z]+(/[A-Za-z0-9_+-]+)+)$'
     OR NOT EXISTS (SELECT FROM pg_timezone_names WHERE name=next_timezone)
     OR expected_revision IS NULL OR expected_revision<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace timezone setting';
  END IF;

  SELECT s.timezone,s.revision INTO current_timezone,current_revision
    FROM public.workspace_timezone_settings s WHERE s.workspace_id=target;
  current_timezone := coalesce(current_timezone,'UTC');
  current_revision := coalesce(current_revision,0);
  IF current_timezone=next_timezone AND (expected_revision=current_revision OR (
    current_revision-expected_revision=1 AND EXISTS (
      SELECT FROM public.workspace_timezone_changes c WHERE c.workspace_id=target
        AND c.revision=current_revision AND c.actor_id=actor AND c.timezone=next_timezone
    )
  )) THEN
    RETURN QUERY SELECT current_timezone,current_revision;
    RETURN;
  END IF;
  IF expected_revision<>current_revision OR current_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace timezone revision changed';
  END IF;

  INSERT INTO public.workspace_timezone_settings AS s(workspace_id,timezone,revision)
    VALUES(target,next_timezone,current_revision+1)
    ON CONFLICT (workspace_id) DO UPDATE SET timezone=EXCLUDED.timezone,revision=EXCLUDED.revision;
  INSERT INTO public.workspace_timezone_changes(workspace_id,revision,actor_id,previous_timezone,timezone)
    VALUES(target,current_revision+1,actor,current_timezone,next_timezone);
  RETURN QUERY SELECT next_timezone,current_revision+1;
END $$;

REVOKE ALL ON FUNCTION workspace_default_timezone(uuid),can_manage_workspace_timezone(uuid),
  require_workspace_timezone_operator(uuid,text),read_workspace_timezone(uuid,text),
  change_workspace_timezone(uuid,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION workspace_default_timezone(uuid),can_manage_workspace_timezone(uuid),
  read_workspace_timezone(uuid,text),change_workspace_timezone(uuid,text,text,integer) TO dashboard_runtime;
