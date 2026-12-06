ALTER TABLE workspace_module_delegations
  DROP CONSTRAINT workspace_module_delegations_module_check,
  ADD CHECK (module IN ('calendar','finance','notes','projects','storage','tasks'));

ALTER TABLE workspace_module_changes
  DROP CONSTRAINT workspace_module_changes_module_check,
  ADD CHECK (module IN ('calendar','finance','notes','projects','storage','tasks'));

CREATE FUNCTION workspace_module_can_enable(target uuid, feature text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE feature
    WHEN 'calendar' THEN public.workspace_module_enabled(target,'projects')
    WHEN 'tasks' THEN public.workspace_module_enabled(target,'projects')
    WHEN 'storage' THEN EXISTS (
      SELECT FROM public.workspace_storage_policies p WHERE p.workspace_id=target
    )
    ELSE true
  END
$$;

REVOKE ALL ON FUNCTION workspace_module_can_enable(uuid,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION read_workspace_module_settings(target uuid, session_digest text)
RETURNS TABLE(module text,enabled boolean,revision integer,can_enable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.can_manage_workspace_modules(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN QUERY
    SELECT d.module,m.module IS NOT NULL,coalesce(c.revision,0),
      public.workspace_module_can_enable(target,d.module)
    FROM public.workspace_module_delegations d
    LEFT JOIN public.workspace_modules m ON m.workspace_id=d.workspace_id AND m.module=d.module
    LEFT JOIN LATERAL (SELECT h.revision FROM public.workspace_module_changes h
      WHERE h.workspace_id=d.workspace_id AND h.module=d.module ORDER BY h.revision DESC LIMIT 1) c ON true
    WHERE d.workspace_id=target AND d.user_id=public.app_user_id()
      AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp())
    ORDER BY d.module;
END $$;

CREATE OR REPLACE FUNCTION change_workspace_module(target uuid, session_digest text, feature text,
  next_enabled boolean, expected_revision integer)
RETURNS TABLE(module text,enabled boolean,revision integer,can_enable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        previous public.workspace_module_changes%ROWTYPE;
        current_revision integer;
        current_enabled boolean;
        available boolean;
BEGIN
  IF feature IS NULL OR feature NOT IN ('calendar','finance','notes','projects','storage','tasks') OR next_enabled IS NULL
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
  available := public.workspace_module_can_enable(target,feature);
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
