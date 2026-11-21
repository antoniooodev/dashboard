CREATE TABLE workspace_module_delegations (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  module text NOT NULL CHECK (module IN ('calendar','notes')),
  expires_at timestamptz,
  PRIMARY KEY (workspace_id,user_id,module),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE workspace_module_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_module_delegations FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_workspace_module_delegations ON workspace_module_delegations
  TO CURRENT_USER USING (true);

CREATE TABLE workspace_module_changes (
  workspace_id uuid NOT NULL,
  module text NOT NULL CHECK (module IN ('calendar','notes')),
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL,
  enabled boolean NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,module,revision),
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE workspace_module_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_module_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_reads_workspace_module_changes ON workspace_module_changes
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_workspace_module_changes ON workspace_module_changes
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE FUNCTION can_manage_workspace_modules(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND EXISTS (
    SELECT FROM public.workspace_module_delegations d
    WHERE d.workspace_id=target AND d.user_id=public.app_user_id()
      AND (d.expires_at IS NULL OR d.expires_at>now())
  )
$$;

CREATE FUNCTION require_workspace_module_mfa(session_digest text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.sessions s
    WHERE s.digest=session_digest AND s.user_id=public.app_user_id() AND s.membership_mfa
      AND s.authenticated_at BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()
      AND s.expires_at>clock_timestamp() AND s.last_active_at>clock_timestamp()-interval '30 minutes') THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
END $$;

CREATE FUNCTION read_workspace_module_settings(target uuid, session_digest text)
RETURNS TABLE(module text,enabled boolean,revision integer,can_enable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.can_manage_workspace_modules(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN QUERY
    SELECT d.module,m.module IS NOT NULL,coalesce(c.revision,0),
      d.module<>'calendar' OR public.workspace_module_enabled(target,'projects')
    FROM public.workspace_module_delegations d
    LEFT JOIN public.workspace_modules m ON m.workspace_id=d.workspace_id AND m.module=d.module
    LEFT JOIN LATERAL (SELECT h.revision FROM public.workspace_module_changes h
      WHERE h.workspace_id=d.workspace_id AND h.module=d.module ORDER BY h.revision DESC LIMIT 1) c ON true
    WHERE d.workspace_id=target AND d.user_id=public.app_user_id()
      AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp())
    ORDER BY d.module;
END $$;

CREATE FUNCTION change_workspace_module(target uuid, session_digest text, feature text,
  next_enabled boolean, expected_revision integer)
RETURNS TABLE(module text,enabled boolean,revision integer,can_enable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        previous public.workspace_module_changes%ROWTYPE;
        current_revision integer;
        current_enabled boolean;
        available boolean;
BEGIN
  IF feature IS NULL OR feature NOT IN ('calendar','notes') OR next_enabled IS NULL
     OR expected_revision IS NULL OR expected_revision<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace module change';
  END IF;
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.workspace_module_delegations d
    WHERE d.workspace_id=target AND d.user_id=actor AND d.module=feature
      AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp()) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  SELECT EXISTS (SELECT FROM public.workspace_modules m
    WHERE m.workspace_id=target AND m.module=feature) INTO current_enabled;
  SELECT * INTO previous FROM public.workspace_module_changes h
    WHERE h.workspace_id=target AND h.module=feature ORDER BY h.revision DESC LIMIT 1;
  current_revision := coalesce(previous.revision,0);
  available := feature<>'calendar' OR public.workspace_module_enabled(target,'projects');
  IF current_enabled=next_enabled AND (expected_revision=current_revision OR (
    current_revision-expected_revision=1 AND previous.actor_id=actor AND previous.enabled=next_enabled
  )) THEN
    RETURN QUERY SELECT feature,current_enabled,current_revision,available;
    RETURN;
  END IF;
  IF expected_revision<>current_revision OR current_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace module revision changed';
  END IF;
  IF next_enabled AND NOT available THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Workspace module dependency unavailable';
  END IF;
  IF next_enabled THEN
    INSERT INTO public.workspace_modules(workspace_id,module) VALUES(target,feature);
  ELSE
    DELETE FROM public.workspace_modules m WHERE m.workspace_id=target AND m.module=feature;
  END IF;
  INSERT INTO public.workspace_module_changes(workspace_id,module,revision,actor_id,enabled)
    VALUES(target,feature,current_revision+1,actor,next_enabled);
  RETURN QUERY SELECT feature,next_enabled,current_revision+1,available;
END $$;

REVOKE ALL ON FUNCTION can_manage_workspace_modules(uuid),require_workspace_module_mfa(text),
  read_workspace_module_settings(uuid,text),change_workspace_module(uuid,text,text,boolean,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_manage_workspace_modules(uuid),read_workspace_module_settings(uuid,text),
  change_workspace_module(uuid,text,text,boolean,integer) TO dashboard_runtime;
